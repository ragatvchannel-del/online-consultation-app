// Phone and browser notifications (Web Push), written with Node's own crypto: no library and
// no account needed. The key pair is made once and kept in Redis.
//   message encryption: RFC 8291 (aes128gcm)   sender signature: RFC 8292 (VAPID, ES256)

const crypto = require('node:crypto');
const { redis } = require('./_store');

const VAPID = 'vic:vapid';
const ADMIN_DEVICES = 'vic:push:admin';
const patientDevices = (orderId) => 'vic:push:p:' + orderId;
const MAX_DEVICES = 10;

// Only the browsers' real push services: the address comes from the visitor's browser, and our
// server must never be made to call any other address.
const HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const b64 = (s) => Buffer.from(String(s), 'base64url');

function cleanSubscription(input) {
  try {
    const url = new URL(input.endpoint);
    if (url.protocol !== 'https:' || url.port || url.href.length > 1000 || !HOSTS.some((h) => h.test(url.hostname))) return null;
    if (b64(input.keys.p256dh).length !== 65 || b64(input.keys.p256dh)[0] !== 4 || b64(input.keys.auth).length !== 16) return null;
    return { endpoint: url.href, keys: { p256dh: String(input.keys.p256dh), auth: String(input.keys.auth) } };
  } catch { return null; }
}

function encrypt(text, keys, salt = crypto.randomBytes(16), privateKey = null) {
  const them = b64(keys.p256dh);
  const ecdh = crypto.createECDH('prime256v1');
  if (privateKey) ecdh.setPrivateKey(privateKey); else ecdh.generateKeys();
  const us = ecdh.getPublicKey();
  const ikm = hmac(hmac(b64(keys.auth), ecdh.computeSecret(them)), Buffer.concat([Buffer.from('WebPush: info\0'), them, us, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const key = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([salt, Buffer.from([0, 0, 16, 0, us.length]), us, body]);
}

async function vapidKeys() {
  const [stored] = await redis([['GET', VAPID]]);
  if (stored) return JSON.parse(stored);
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const publicKey = Buffer.concat([Buffer.from([4]), b64(jwk.x), b64(jwk.y)]).toString('base64url');
  const [, kept] = await redis([['SET', VAPID, JSON.stringify({ publicKey, jwk }), 'NX'], ['GET', VAPID]]);
  return JSON.parse(kept);
}
const publicKey = async () => (await vapidKeys()).publicKey;

function authorization(endpoint, vapid) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://vigneshhospitals.in'
  });
  const signature = crypto.sign('sha256', Buffer.from(body), { key: crypto.createPrivateKey({ key: vapid.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${body}.${signature.toString('base64url')}, k=${vapid.publicKey}`;
}

// Remembers one device. Returns false if the subscription is not acceptable.
async function saveDevice(list, input, days) {
  const sub = cleanSubscription(input);
  if (!sub) return false;
  const field = crypto.createHash('sha256').update(sub.endpoint).digest('hex').slice(0, 24);
  const [count, known] = await redis([['HLEN', list], ['HEXISTS', list, field]]);
  if (!known && count >= MAX_DEVICES) return false;
  const commands = [['HSET', list, field, JSON.stringify(sub)]];
  if (days) commands.push(['EXPIRE', list, String(days * 86400)]);
  await redis(commands);
  return true;
}

// Sends { title, body, url, tag } to every device in a list. Returns how many accepted it.
async function sendToDevices(list, message) {
  const [flat] = await redis([['HGETALL', list]]);
  if (!Array.isArray(flat) || !flat.length) return 0;
  const vapid = await vapidKeys();
  const gone = [];
  let sent = 0;
  const jobs = [];
  for (let i = 0; i < flat.length; i += 2) {
    const field = flat[i];
    jobs.push((async () => {
      const sub = JSON.parse(flat[i + 1]);
      const response = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          authorization: authorization(sub.endpoint, vapid),
          'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', ttl: '900', urgency: 'high'
        },
        body: encrypt(JSON.stringify(message), sub.keys)
      });
      if (response.ok) sent++;
      else if (response.status === 404 || response.status === 410) gone.push(field); // turned off on that device
      else console.error('Push refused', new URL(sub.endpoint).hostname, response.status);
    })().catch((e) => console.error('Push failed', e.message)));
  }
  await Promise.all(jobs);
  if (gone.length) await redis([['HDEL', list, ...gone]]);
  return sent;
}

module.exports = { ADMIN_DEVICES, patientDevices, publicKey, saveDevice, sendToDevices, encrypt, cleanSubscription };

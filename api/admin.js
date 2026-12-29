// /api/admin?a=... — the admin panel's server side.
//   POST a=login {username, password}   GET a=me   POST a=logout
//   GET a=settings   POST a=settings {...}   GET a=bookings   POST a=deleteBooking {orderId}
//   GET a=call&o=<order id>   the doctor's video link for one booking
//
// The admin username and password hash are Vercel environment variables:
//   ADMIN_USERNAME        e.g. admin@vigneshhospitals.in
//   ADMIN_PASSWORD_HASH   made with: node scripts/admin-password.js
// The password itself is never stored anywhere. After 5 wrong tries from one address,
// login is blocked for 15 minutes. A login lasts 8 hours, or 30 days when
// "Keep me logged in" is ticked.

const crypto = require('node:crypto');
const store = require('./_store');
const { THEMES, FONTS } = require('./_themes');
const { sendJson, ORDER_RE } = require('./_lib');

const SESSION_HOURS = 8;
const REMEMBER_HOURS = 30 * 24;
const COOKIE = 'vic_admin';

function adminConfig() {
  const username = (process.env.ADMIN_USERNAME || '').trim();
  // Forgive copy-paste extras: spaces, line breaks or quotes around or inside the line.
  const hash = (process.env.ADMIN_PASSWORD_HASH || '').replace(/[\s"'`]/g, '').replace(/^ADMIN_PASSWORD_HASH=/, '');
  return username && /^scrypt:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(hash) ? { username, hash } : null;
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function passwordMatches(password, stored) {
  const [, salt, expected] = stored.split(':');
  const actual = crypto.scryptSync(String(password), Buffer.from(salt, 'base64'), 32).toString('base64');
  return safeEqual(actual, expected);
}

// The session is signed with a key made from the password hash, so changing the password
// logs every session out.
const sessionKey = (cfg) => crypto.createHash('sha256').update('vic-admin-session:' + cfg.hash).digest();

function makeSession(cfg, hours) {
  const body = Buffer.from(JSON.stringify({ u: cfg.username, exp: Date.now() + hours * 3600 * 1000 })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', sessionKey(cfg)).update(body).digest('base64url');
}

function readSession(req, cfg) {
  const cookie = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='));
  if (!cookie) return null;
  const [body, sig] = cookie.slice(COOKIE.length + 1).split('.');
  if (!body || !sig) return null;
  if (!safeEqual(sig, crypto.createHmac('sha256', sessionKey(cfg)).update(body).digest('base64url'))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return data.u === cfg.username && data.exp > Date.now() ? data : null;
  } catch { return null; }
}

function setCookie(res, value, maxAge) {
  res.setHeader('set-cookie', `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`);
}

function clientIp(req) {
  return String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
}

module.exports = async function handler(req, res) {
  const action = String((req.query && req.query.a) || '');
  const cfg = adminConfig();
  if (!cfg) {
    // Says which setting is wrong, never its value.
    const rawHash = (process.env.ADMIN_PASSWORD_HASH || '').replace(/[\s"'`]/g, '').replace(/^ADMIN_PASSWORD_HASH=/, '');
    const detail = !(process.env.ADMIN_USERNAME || '').trim() ? 'ADMIN_USERNAME is empty or missing in this deployment.'
      : !rawHash ? 'ADMIN_PASSWORD_HASH is empty or missing in this deployment.'
      : !rawHash.startsWith('scrypt:') ? 'ADMIN_PASSWORD_HASH does not start with "scrypt:".'
      : 'ADMIN_PASSWORD_HASH starts with "scrypt:" but the rest is not in the expected form (' + rawHash.split(':').length + ' parts separated by ":", expected 3; ' + rawHash.length + ' characters, expected 76).';
    return sendJson(res, 503, { error: 'not_configured', detail });
  }
  if (!store.storeReady()) return sendJson(res, 503, { error: 'no_database' });

  // Changes must come from our own page as JSON (with the SameSite cookie this blocks other sites).
  if (req.method === 'POST' && !String(req.headers['content-type'] || '').includes('application/json')) {
    return sendJson(res, 415, { error: 'json_only' });
  }

  try {
    if (action === 'login' && req.method === 'POST') {
      const ip = clientIp(req);
      if (await store.loginBlocked(ip)) return sendJson(res, 429, { error: 'blocked' });
      const body = await readBody(req);
      const userOk = safeEqual(String(body.username || '').trim().toLowerCase(), cfg.username.toLowerCase());
      const passOk = passwordMatches(String(body.password || ''), cfg.hash);
      if (!userOk || !passOk) {
        await store.recordLoginFail(ip);
        return sendJson(res, 401, { error: 'wrong' });
      }
      await store.clearLoginFails(ip);
      const hours = body.remember === true ? REMEMBER_HOURS : SESSION_HOURS;
      setCookie(res, makeSession(cfg, hours), hours * 3600);
      return sendJson(res, 200, { ok: true, username: cfg.username });
    }

    if (action === 'logout' && req.method === 'POST') {
      setCookie(res, '', 0);
      return sendJson(res, 200, { ok: true });
    }

    const session = readSession(req, cfg);
    if (!session) return sendJson(res, 401, { error: 'login' });

    if (action === 'me' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, username: session.u });
    }

    if (action === 'settings' && req.method === 'GET') {
      const settings = await store.getSettings({ fresh: true });
      return sendJson(res, 200, { settings, hospitalEmailDefault: (process.env.HOSPITAL_EMAIL || '').trim(), themes: THEMES, fonts: FONTS });
    }

    if (action === 'settings' && req.method === 'POST') {
      const current = await store.getSettings({ fresh: true });
      const { settings, error } = store.validateSettings(await readBody(req), current);
      if (error) return sendJson(res, 400, { error });
      const saved = await store.saveSettings(settings);
      console.log('Admin settings saved by', session.u, '— fee', saved.fee, 'bookingsOpen', saved.bookingsOpen);
      return sendJson(res, 200, { ok: true, settings: saved });
    }

    if (action === 'bookings' && req.method === 'GET') {
      const offset = Math.max(0, Math.floor(Number(req.query.offset)) || 0);
      return sendJson(res, 200, await store.listBookings(offset));
    }

    // Used by the link in the hospital's WhatsApp message: only a logged-in admin gets the doctor link.
    if (action === 'call' && req.method === 'GET') {
      const orderId = String(req.query.o || '');
      const booking = ORDER_RE.test(orderId) ? await store.getBooking(orderId) : null;
      return booking ? sendJson(res, 200, { doctorLink: booking.doctorLink }) : sendJson(res, 404, { error: 'not_found' });
    }

    if (action === 'deleteBooking' && req.method === 'POST') {
      const orderId = String((await readBody(req)).orderId || '');
      if (!ORDER_RE.test(orderId)) return sendJson(res, 400, { error: 'orderId' });
      const removed = await store.deleteBooking(orderId);
      console.log('Admin deleted booking', orderId, 'by', session.u, removed ? '' : '(was not listed)');
      return sendJson(res, 200, { ok: true, removed });
    }

    return sendJson(res, 404, { error: 'unknown' });
  } catch (error) {
    console.error('Admin action failed:', action, error.message);
    return sendJson(res, 500, { error: 'server' });
  }
};

// Alerts for the doctor on Telegram (free). The bot is made with @BotFather and its token is kept
// only in the Vercel environment variable TELEGRAM_BOT_TOKEN. A Telegram account gets alerts only
// after someone logged in to the admin panel has connected it with a one-time code, because the
// messages carry patients' names, numbers and the doctor's video link.

const crypto = require('node:crypto');
const { redis } = require('./_store');

const CHATS = 'vic:tg:chats';   // hash: chat id -> name shown in the admin panel
const CODE = 'vic:tg:code';     // the one-time code waiting to be used
const MAX_CHATS = 5;

const botToken = () => (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const ready = () => Boolean(botToken());

async function call(method, body) {
  let response;
  try {
    response = await fetch('https://api.telegram.org/bot' + botToken() + '/' + method, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(6000)
    });
  } catch (e) { throw new Error('Telegram did not answer (' + e.name + ')'); } // never the address: it holds the token
  const data = await response.json().catch(() => ({}));
  if (!data.ok) throw Object.assign(new Error('Telegram ' + response.status + ': ' + String(data.description || '').slice(0, 150)), { status: response.status });
  return data.result;
}

async function chats() {
  const [flat] = await redis([['HGETALL', CHATS]]);
  const out = [];
  if (Array.isArray(flat)) for (let i = 0; i < flat.length; i += 2) out.push({ id: flat[i], name: flat[i + 1] });
  return out;
}

const send = (id, text, link) => call('sendMessage', {
  chat_id: id, text, link_preview_options: { is_disabled: true },
  ...(link ? { reply_markup: { inline_keyboard: [[{ text: link.label, url: link.url }]] } } : {})
});

// Sends to every connected account. Returns how many got it. Never throws.
async function sendToDoctor(text, link) {
  if (!ready()) return 0;
  try {
    const list = await chats();
    const results = await Promise.all(list.map((c) => send(c.id, text, link).then(() => true, async (e) => {
      console.error('Telegram message failed:', e.message);
      if (e.status === 403) await redis([['HDEL', CHATS, c.id]]); // the bot was blocked or deleted there
      return false;
    })));
    return results.filter(Boolean).length;
  } catch (e) {
    console.error('Telegram alert failed:', e.message);
    return 0;
  }
}

// A link that opens the bot with a one-time code, good for 15 minutes.
async function connectLink() {
  const { username } = await call('getMe');
  const code = crypto.randomBytes(18).toString('base64url');
  await redis([['SET', CODE, code, 'EX', '900']]);
  return 'https://t.me/' + username + '?start=' + code;
}

// Looks for the message Telegram sends when START is pressed on that link. True once connected.
async function finishConnecting() {
  const [code] = await redis([['GET', CODE]]);
  if (!code) return false;
  const updates = await call('getUpdates', { allowed_updates: ['message'], timeout: 0 });
  if (!updates.length) return false;
  const hit = updates.map((u) => u.message).find((m) => m && m.text === '/start ' + code && m.chat && m.chat.type === 'private');
  if (hit) {
    const list = await chats(), id = String(hit.chat.id);
    if (list.length >= MAX_CHATS && !list.some((c) => c.id === id)) throw Object.assign(new Error('too many Telegram accounts'), { full: true });
    const name = [hit.chat.first_name, hit.chat.last_name].filter(Boolean).join(' ').slice(0, 60) || 'Telegram';
    await redis([['HSET', CHATS, id, name], ['DEL', CODE]]);
    await send(id, '✅ Connected to Vignesh Hospital online consultation.\nYou will get new bookings, a reminder 10 minutes before each appointment, and an alert when a patient opens the video call.').catch((e) => console.error(e.message));
  }
  await call('getUpdates', { offset: updates[updates.length - 1].update_id + 1, limit: 1, timeout: 0 }).catch(() => {}); // these are read
  return Boolean(hit);
}

const removeChat = (id) => redis([['HDEL', CHATS, String(id)]]);

module.exports = { ready, chats, sendToDoctor, connectLink, finishConnecting, removeChat };

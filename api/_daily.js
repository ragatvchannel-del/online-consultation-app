// Daily (daily.co) video rooms for paid consultations.
// Vercel environment variables (same Daily account as the hospital software is fine):
//   DAILY_API_KEY   the Daily API key
//   DAILY_DOMAIN    the Daily subdomain, e.g. "vigneshhospital" for vigneshhospital.daily.co
// This site's rooms are named "vic-…"; the hospital software's are "vh-…", so they never mix.

const API = 'https://api.daily.co/v1';

function dailyDomain() {
  const raw = (process.env.DAILY_DOMAIN || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.daily\.co$/, '');
  return /^[a-z0-9-]+$/.test(raw) ? raw : '';
}

const dailyReady = () => Boolean((process.env.DAILY_API_KEY || '').trim() && dailyDomain());

async function call(path, body) {
  const response = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + process.env.DAILY_API_KEY.trim(), 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

// The private room for one booking. Made the first time anyone opens a link; after that the
// existing room is used. It closes by itself at `exp` (unix seconds), which is brought up to
// date each time, because the doctor can change the appointment.
async function ensureRoom(name, exp) {
  const made = await call('/rooms', {
    name,
    privacy: 'private',
    properties: {
      exp, eject_at_room_exp: true, enable_prejoin_ui: true,
      enable_chat: true, enable_screenshare: true, max_participants: 4, lang: 'en'
    }
  });
  if (made.ok) return name;
  const found = await call('/rooms/' + encodeURIComponent(name), { properties: { exp } });
  if (found.ok) return name;
  throw new Error('Daily room ' + made.status + ': ' + (made.data.info || made.data.error || 'failed'));
}

// A join link for one person. Without a userName, Daily asks for the name. Only people with a token can enter a private room.
// The doctor is the room owner (can remove people).
async function joinUrl(room, { userName, owner, exp }) {
  const token = await call('/meeting-tokens', {
    properties: { room_name: room, ...(userName ? { user_name: String(userName).slice(0, 60) } : {}), is_owner: Boolean(owner), exp }
  });
  if (!token.ok || !token.data.token) throw new Error('Daily token ' + token.status + ': ' + (token.data.info || token.data.error || 'failed'));
  return 'https://' + dailyDomain() + '.daily.co/' + encodeURIComponent(room) + '?t=' + encodeURIComponent(token.data.token);
}

module.exports = { dailyReady, ensureRoom, joinUrl };

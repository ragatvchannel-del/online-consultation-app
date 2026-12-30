// /api/admin?a=... — the admin panel's server side.
//   POST a=login {username, password}   GET a=me   POST a=logout
//   GET a=settings   POST a=settings {...}   GET a=bookings   POST a=deleteBooking {orderId}
//   GET a=call&o=<order id>   the doctor's video link for one booking
//   GET a=slots   POST a=addSlots {from, to, start, end, minutes, days}   POST a=removeSlots {ids}
//   POST a=saveWeek {minutes, ahead, days, special}   the weekly timetable and leave dates
//   POST a=slotsOn {on}       patients must choose a time, or not
//   POST a=moveBooking {orderId, slot}   gives a booking another time and tells the patient
//   POST a=push {sub}         notifications on this device when a patient opens the call
//   GET a=telegram   POST a=telegram {do: link | check | test | remove, id}   the doctor's Telegram alerts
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
const { sendJson, ORDER_RE, videoLinks, sendMovedEmail } = require('./_lib');
const slots = require('./_slots');
const push = require('./_push');
const { planReminder } = require('./_queue');
const telegram = require('./_telegram');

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

// What the panel needs besides the saved record: the time in words, and the common link
function forPanel(b) {
  let origin = 'https://vigneshhospitals.in';
  try { origin = new URL(b.patientLink).origin; } catch {}
  return { ...b, commonLink: videoLinks(b.orderId, origin).commonLink, when: b.slot ? slots.slotText(b.slot, b.slotMin) : null };
}

// Today's and later times, with who booked them
async function slotList(week) {
  await slots.fillAhead();
  const today = slots.dayStart();
  const list = await slots.withState((await slots.allSlots()).filter((s) => slots.startOf(s.id) >= today));
  const names = new Map((await store.getBookings(list.filter((s) => s.order).map((s) => s.order))).map((b) => [b.orderId, b]));
  return list.map((s) => {
    const b = names.get(s.order);
    return {
      id: s.id, m: s.m, day: slots.dayText(s.id).en, time: slots.timeText(s.id).en, text: slots.slotText(s.id, s.m).en,
      past: slots.startOf(s.id) <= Date.now(), paying: Boolean(s.held && !s.order),
      booked: s.order ? { name: b ? b.name : 'Booked', bookingId: b ? b.bookingId : '', orderId: s.order } : null,
      // booked, but outside the doctor's timings now (for example on a leave day)
      outside: Boolean(week && s.order && !slots.fitsWeek(week, s.id, s.m))
    };
  });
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
      const { bookings, next } = await store.listBookings(offset);
      return sendJson(res, 200, { bookings: bookings.map(forPanel), next });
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
      const booking = await store.getBooking(orderId);
      const removed = await store.deleteBooking(orderId);
      if (booking && booking.slot) await slots.freeSlot(booking.slot, orderId); // the time can be booked again
      console.log('Admin deleted booking', orderId, 'by', session.u, removed ? '' : '(was not listed)');
      return sendJson(res, 200, { ok: true, removed });
    }

    if (action === 'slots' && req.method === 'GET') {
      const week = await slots.getWeek();
      const settings = await store.getSettings({ fresh: true });
      return sendJson(res, 200, { on: Boolean(settings.slotsOn), week, slots: await slotList(week) });
    }

    if (action === 'saveWeek' && req.method === 'POST') {
      const result = await slots.saveWeek(await readBody(req));
      return sendJson(res, result.error ? 400 : 200, result);
    }

    if (action === 'slotsOn' && req.method === 'POST') {
      const on = (await readBody(req)).on === true;
      const current = await store.getSettings({ fresh: true });
      await store.saveSettings({ ...current, slotsOn: on });
      return sendJson(res, 200, { ok: true, on });
    }

    if (action === 'addSlots' && req.method === 'POST') {
      const result = await slots.addSlots(await readBody(req));
      return sendJson(res, result.error ? 400 : 200, result);
    }

    if (action === 'removeSlots' && req.method === 'POST') {
      const { ids } = await readBody(req);
      return sendJson(res, 200, await slots.removeSlots(Array.isArray(ids) ? ids : []));
    }

    if (action === 'moveBooking' && req.method === 'POST') {
      const { orderId, slot } = await readBody(req);
      const booking = ORDER_RE.test(String(orderId)) ? await store.getBooking(orderId) : null;
      if (!booking) return sendJson(res, 404, { error: 'not_found' });
      const free = (await slots.freeSlots()).find((s) => s.id === slot);
      if (!free || !await slots.bookSlot(slot, free.m, orderId)) return sendJson(res, 409, { error: 'slot_taken' });
      if (booking.slot && booking.slot !== slot) await slots.freeSlot(booking.slot, orderId);
      const moved = { ...booking, slot, slotMin: free.m };
      delete moved.slotLost;
      await store.updateBooking(moved);
      console.log('Admin moved booking', orderId, 'to', slot, 'by', session.u);
      const when = slots.slotText(slot, free.m)[moved.lang === 'en' ? 'en' : 'ta'];
      const [emailed] = await Promise.all([
        sendMovedEmail(moved).catch((e) => { console.error('Email about the new time failed', orderId, e.message); return false; }),
        push.sendToDevices(push.patientDevices(orderId), {
          title: moved.lang === 'en' ? '📅 Your new consultation time' : '📅 உங்கள் புதிய ஆலோசனை நேரம்', body: when, url: moved.patientLink, tag: orderId + '-time'
        }).catch((e) => console.error('Notification about the new time failed', orderId, e.message)),
        planReminder(slot).catch((e) => console.error('Planning the reminder failed', orderId, e.message))
      ]);
      return sendJson(res, 200, { ok: true, emailed, booking: forPanel(moved) });
    }

    if (action === 'push' && req.method === 'POST') {
      const { sub } = await readBody(req);
      if (!await push.saveDevice(push.ADMIN_DEVICES, sub, 0)) return sendJson(res, 400, { error: 'subscription' });
      return sendJson(res, 200, { ok: true });
    }

    if (action === 'telegram') {
      if (req.method === 'GET') return sendJson(res, 200, { ready: telegram.ready(), chats: telegram.ready() ? await telegram.chats() : [] });
      const body = await readBody(req);
      if (!telegram.ready()) return sendJson(res, 400, { error: 'not_set_up' });
      try {
        if (body.do === 'link') return sendJson(res, 200, { url: await telegram.connectLink() });
        if (body.do === 'check') return sendJson(res, 200, { connected: await telegram.finishConnecting() });
        if (body.do === 'test') return sendJson(res, 200, { sent: await telegram.sendToDoctor('🔔 Test alert from the Vignesh Hospital admin panel. Telegram alerts are working.') });
        if (body.do === 'remove') { await telegram.removeChat(body.id); return sendJson(res, 200, { ok: true }); }
      } catch (e) {
        console.error('Telegram setup:', e.message);
        return sendJson(res, 502, { error: e.full ? 'full' : e.status === 401 || e.status === 404 ? 'token' : 'telegram' });
      }
      return sendJson(res, 400, { error: 'do' });
    }

    return sendJson(res, 404, { error: 'unknown' });
  } catch (error) {
    console.error('Admin action failed:', action, error.message);
    return sendJson(res, 500, { error: 'server' });
  }
};

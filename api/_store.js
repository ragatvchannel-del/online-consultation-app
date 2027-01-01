// Storage for the admin panel: site settings and paid bookings, kept in Upstash Redis.
// Everything that reads or writes stored data goes through this one file, so moving to
// another database later (for example Supabase) means rewriting only this file.
//
// Connection details come from Vercel environment variables, added automatically by the
// Upstash integration: KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL +
// UPSTASH_REDIS_REST_TOKEN). If the database cannot be reached, the site keeps working with
// the last settings it read, or the defaults below.

const { isTheme, isFont } = require('./_themes');

const DEFAULT_SETTINGS = Object.freeze({
  fee: 199,                       // consultation fee in INR
  bookingsOpen: true,
  slotsOn: false,                 // patients must choose one of the doctor's appointment times
  closedMessageTa: 'ஆன்லைன் ஆலோசனை முன்பதிவு தற்காலிகமாக நிறுத்தப்பட்டுள்ளது. விவரங்களுக்கு WhatsApp செய்யவும்.',
  closedMessageEn: 'Online consultation booking is paused for now. Please message us on WhatsApp for details.',
  bannerOn: false,
  bannerTa: '',
  bannerEn: '',
  whatsapp: '9851234547',         // online consultation WhatsApp number (10 digits)
  hospitalEmail: '',              // empty = use the HOSPITAL_EMAIL environment variable
  theme: 'emerald',               // website colours and font: ids from _themes.js
  font: 'default',
  updatedAt: ''
});

const KEYS = {
  settings: 'vic:settings',
  bookingIndex: 'vic:bookings',            // sorted set: order id, scored by paid time
  booking: (orderId) => 'vic:booking:' + orderId,
  concern: (orderId) => 'vic:concern:' + orderId,
  loginFails: (ip) => 'vic:admin:fail:' + ip,
  findFails: (who) => 'vic:find:fail:' + who
};

function connection() {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  return url && token ? { url, token } : null;
}

const storeReady = () => Boolean(connection());

// Runs several Redis commands in one request. Returns their results in order.
async function redis(commands) {
  const conn = connection();
  if (!conn) throw new Error('Upstash is not set up (KV_REST_API_URL / KV_REST_API_TOKEN missing)');
  const response = await fetch(conn.url + '/pipeline', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + conn.token, 'content-type': 'application/json' },
    body: JSON.stringify(commands)
  });
  const text = await response.text();
  if (!response.ok) throw new Error('Upstash ' + response.status + ': ' + text.slice(0, 200));
  const results = JSON.parse(text);
  for (const r of results) if (r && r.error) throw new Error('Upstash: ' + r.error);
  return results.map((r) => r.result);
}

// ---------- Settings ----------

let lastGood = null;     // last settings read in this server instance
let lastReadAt = 0;

function cleanText(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
}

// Checks and tidies settings sent from the admin panel. Returns { settings } or { error }.
function validateSettings(input, current) {
  const s = Object.assign({}, DEFAULT_SETTINGS, current || {});
  if ('fee' in input) {
    const fee = Number(input.fee);
    if (!Number.isInteger(fee) || fee < 1 || fee > 10000) return { error: 'fee' };
    s.fee = fee;
  }
  if ('bookingsOpen' in input) s.bookingsOpen = Boolean(input.bookingsOpen);
  if ('slotsOn' in input) s.slotsOn = Boolean(input.slotsOn);
  if ('bannerOn' in input) s.bannerOn = Boolean(input.bannerOn);
  for (const key of ['closedMessageTa', 'closedMessageEn', 'bannerTa', 'bannerEn']) {
    if (key in input) s[key] = cleanText(input[key], 300);
  }
  if ('whatsapp' in input) {
    let digits = String(input.whatsapp || '').replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    if (!/^[6-9]\d{9}$/.test(digits)) return { error: 'whatsapp' };
    s.whatsapp = digits;
  }
  if ('hospitalEmail' in input) {
    const email = cleanText(input.hospitalEmail, 120);
    if (email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return { error: 'hospitalEmail' };
    s.hospitalEmail = email;
  }
  if ('theme' in input) {
    if (!isTheme(input.theme)) return { error: 'theme' };
    s.theme = input.theme;
  }
  if ('font' in input) {
    if (!isFont(input.font)) return { error: 'font' };
    s.font = input.font;
  }
  if (s.bannerOn && !s.bannerTa && !s.bannerEn) return { error: 'banner' };
  return { settings: s };
}

// Current settings. Cached for a few seconds per server instance; never throws.
async function getSettings({ fresh = false } = {}) {
  if (!fresh && lastGood && Date.now() - lastReadAt < 5000) return lastGood;
  if (!storeReady()) return lastGood || { ...DEFAULT_SETTINGS };
  try {
    const [raw] = await redis([['GET', KEYS.settings]]);
    const stored = raw ? JSON.parse(raw) : {};
    lastGood = Object.assign({}, DEFAULT_SETTINGS, stored);
    lastReadAt = Date.now();
    return lastGood;
  } catch (error) {
    console.error('Reading settings failed, using last known settings:', error.message);
    return lastGood || { ...DEFAULT_SETTINGS };
  }
}

async function saveSettings(settings) {
  const toSave = Object.assign({}, settings, { updatedAt: new Date().toISOString() });
  await redis([['SET', KEYS.settings, JSON.stringify(toSave)]]);
  lastGood = Object.assign({}, DEFAULT_SETTINGS, toSave);
  lastReadAt = Date.now();
  return lastGood;
}

// ---------- Bookings ----------

// Saves a paid booking once. Repeat calls (page check + webhook) keep the first save.
async function saveBooking(b) {
  if (!storeReady()) return false;
  const record = {
    orderId: b.orderId, bookingId: b.bookingId, name: b.name, phone: b.phone, email: b.email,
    concern: b.concern, lang: b.lang, amount: b.amount, paidAt: new Date().toISOString(),
    patientLink: b.patientLink, doctorLink: b.doctorLink,
    ...(b.slot ? { slot: b.slot, slotMin: b.slotMin } : {}), ...(b.slotLost ? { slotLost: true } : {})
  };
  const [created] = await redis([['SET', KEYS.booking(b.orderId), JSON.stringify(record), 'NX']]);
  if (created === 'OK') await redis([['ZADD', KEYS.bookingIndex, 'NX', String(Date.now()), b.orderId]]);
  return created === 'OK';
}

// Newest bookings first, one page at a time. `next` is the offset of the following page, or null.
const PAGE_SIZE = 300;
async function listBookings(offset = 0) {
  const [ids] = await redis([['ZREVRANGE', KEYS.bookingIndex, String(offset), String(offset + PAGE_SIZE - 1)]]);
  if (!ids || !ids.length) return { bookings: [], next: null };
  const [rows] = await redis([['MGET', ...ids.map(KEYS.booking)]]);
  return {
    bookings: rows.filter((r) => r && r !== DELETED).map((r) => JSON.parse(r)),
    next: ids.length === PAGE_SIZE ? offset + PAGE_SIZE : null
  };
}

// "My Booking" on the site: the booking with this number (the ABC123 of VIC-ABC123), if the
// mobile number or the name matches too. Wrong tries are counted per visitor and per booking
// number, so nobody can guess their way into someone else's booking.
const FIND_TRIES = 10;
const FIND_BLOCK_SECONDS = 15 * 60;
const plainName = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
function isSamePatient(b, who) {
  const digits = who.replace(/[\s+()-]/g, '');
  if (/^\d{10,13}$/.test(digits)) return digits.slice(-10) === String(b.phone).slice(-10);
  const given = plainName(who), name = plainName(b.name);
  return given.length >= 3 && (given === name || given === name.split(' ')[0]);
}
async function findBooking(number, who, ip) {
  const keys = [KEYS.findFails('ip:' + ip), KEYS.findFails('no:' + number)];
  const [fails] = await redis([['MGET', ...keys]]);
  if (fails.some((n) => Number(n || 0) >= FIND_TRIES)) return { blocked: true };
  const [ids] = await redis([['ZREVRANGE', KEYS.bookingIndex, '0', '19999']]);
  const booking = (await getBookings((ids || []).filter((id) => id.startsWith('vic_' + number)))).find((b) => isSamePatient(b, who));
  if (!booking) await redis(keys.flatMap((k) => [['INCR', k], ['EXPIRE', k, String(FIND_BLOCK_SECONDS)]]));
  return { booking };
}

// The patient's health concern normally travels in the Cashfree order. When Cashfree refuses
// the text, it is kept here for 7 days so the paid booking and the emails still have it.
async function saveConcern(orderId, concern) {
  await redis([['SET', KEYS.concern(orderId), concern], ['EXPIRE', KEYS.concern(orderId), String(7 * 86400)]]);
}
async function readConcern(orderId) {
  const [concern] = await redis([['GET', KEYS.concern(orderId)]]);
  return concern || '';
}

// One saved booking: { booking, deleted }. booking is null if it was never saved, or was deleted.
async function lookUpBooking(orderId) {
  const [row] = await redis([['GET', KEYS.booking(orderId)]]);
  return { booking: row && row !== DELETED ? JSON.parse(row) : null, deleted: row === DELETED };
}
const getBooking = async (orderId) => (await lookUpBooking(orderId)).booking;

// Several saved bookings by order id (missing ones are left out).
async function getBookings(orderIds) {
  if (!orderIds.length) return [];
  const [rows] = await redis([['MGET', ...orderIds.map(KEYS.booking)]]);
  return rows.filter((r) => r && r !== DELETED).map((r) => JSON.parse(r));
}

// Writes a changed booking back (used when the doctor changes the appointment time).
const updateBooking = (b) => redis([['SET', KEYS.booking(b.orderId), JSON.stringify(b)]]);

// True the first time it is called for a key, then false until the seconds are over.
async function firstTime(key, seconds) {
  const [set] = await redis([['SET', 'vic:once:' + key, '1', 'NX', 'EX', String(seconds)]]);
  return set === 'OK';
}

// Removes a booking from the admin list (for test bookings). Cashfree's own record is untouched.
// The record is replaced by a "deleted" marker so a later payment check (the patient reopening
// the page, or a webhook retry) cannot save it again.
const DELETED = 'deleted';
async function deleteBooking(orderId) {
  const [removed] = await redis([['ZREM', KEYS.bookingIndex, orderId], ['SET', KEYS.booking(orderId), DELETED]]);
  return removed === 1;
}

// ---------- Admin login attempts ----------

const MAX_FAILS = 5;
const BLOCK_SECONDS = 15 * 60;

async function loginBlocked(ip) {
  const [count] = await redis([['GET', KEYS.loginFails(ip)]]);
  return Number(count || 0) >= MAX_FAILS;
}

async function recordLoginFail(ip) {
  await redis([['INCR', KEYS.loginFails(ip)], ['EXPIRE', KEYS.loginFails(ip), String(BLOCK_SECONDS)]]);
}

async function clearLoginFails(ip) {
  await redis([['DEL', KEYS.loginFails(ip)]]);
}

module.exports = {
  DEFAULT_SETTINGS, redis, lookUpBooking, getBookings, updateBooking, firstTime, storeReady, getSettings, saveSettings, validateSettings,
  saveBooking, findBooking, listBookings, getBooking, deleteBooking, saveConcern, readConcern, loginBlocked, recordLoginFail, clearLoginFails
};

// Appointment times: which times the doctor offers, who holds or has booked them, and how a
// time is written in Tamil and English. A time's id is its Indian date and time as digits,
// for example "202701021000" = 2 Jan 2027, 10:00 AM.
//
// Redis keys:
//   vic:slots         hash: time id -> minutes (the times added in the admin panel)
//   vic:hold:<id>     a patient is paying for this time (goes away by itself after HOLD_SECONDS)
//   vic:slot:<id>     booked: the order id that has this time

const { redis } = require('./_store');

const SLOTS = 'vic:slots';
const holdKey = (id) => 'vic:hold:' + id;
const bookedKey = (id) => 'vic:slot:' + id;

const IST = 5.5 * 3600 * 1000;
const MINUTE = 60 * 1000;
const HOLD_SECONDS = 20 * 60;      // a time stays reserved this long while the patient pays
const PAY_MINUTES = 17;            // Cashfree stops taking the payment a little before that
const LEAD_MINUTES = 20;           // a time can be booked until this long before it starts
const EARLY_MINUTES = 5;           // links open this long before the start
const OVERRUN_MINUTES = 30;        // a call already running may go on this long after the end

const isSlotId = (id) => typeof id === 'string' && /^20\d{10}$/.test(id) && idOf(startOf(id)) === id;
const startOf = (id) => Date.UTC(+id.slice(0, 4), +id.slice(4, 6) - 1, +id.slice(6, 8), +id.slice(8, 10), +id.slice(10, 12)) - IST;
const endOf = (id, minutes) => startOf(id) + minutes * MINUTE;
const idOf = (ms) => new Date(ms + IST).toISOString().replace(/[-T:]/g, '').slice(0, 12);

// Midnight today in India, in ms
const dayStart = () => startOf(idOf(Date.now()).slice(0, 8) + '0000');

// ---------- Wording ----------

const DAYS_TA = ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'];
const DAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS_TA = ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்'];
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayText(id) {
  const d = new Date(startOf(id) + IST);
  return {
    ta: `${DAYS_TA[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS_TA[d.getUTCMonth()]}`,
    en: `${DAYS_EN[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS_EN[d.getUTCMonth()]}`
  };
}
function clock(ms) {
  const d = new Date(ms + IST);
  const h = d.getUTCHours();
  const time = (h % 12 || 12) + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  const part = h < 4 ? 'இரவு' : h < 12 ? 'காலை' : h < 16 ? 'மதியம்' : h < 19 ? 'மாலை' : 'இரவு';
  return { ta: part + ' ' + time, en: time + (h < 12 ? ' AM' : ' PM') };
}
const timeText = (id) => clock(startOf(id));
// "சனி, 2 ஜனவரி 2027, காலை 10:00 – காலை 10:30"
function slotText(id, minutes) {
  if (!isSlotId(id)) return { ta: '', en: '' };
  const day = dayText(id), a = clock(startOf(id)), b = clock(endOf(id, minutes)), year = id.slice(0, 4);
  return { ta: `${day.ta} ${year}, ${a.ta} – ${b.ta}`, en: `${day.en} ${year}, ${a.en} – ${b.en}` };
}

// ---------- The doctor's times ----------

async function allSlots() {
  const [flat] = await redis([['HGETALL', SLOTS]]);
  const out = [];
  if (Array.isArray(flat)) for (let i = 0; i < flat.length; i += 2) out.push({ id: flat[i], m: Number(flat[i + 1]) });
  return out.filter((s) => isSlotId(s.id) && s.m > 0).sort((a, b) => (a.id < b.id ? -1 : 1));
}

// Adds minutes to each time: { id, m, order: booked by, held: paid for right now by }
async function withState(slots) {
  if (!slots.length) return [];
  const [booked, held] = await redis([
    ['MGET', ...slots.map((s) => bookedKey(s.id))],
    ['MGET', ...slots.map((s) => holdKey(s.id))]
  ]);
  return slots.map((s, i) => ({ ...s, order: booked[i] || '', held: held[i] || '' }));
}

// Times a patient can still choose. `hold` is the browser's own reservation, if it has one.
async function freeSlots(hold = '') {
  const from = Date.now() + LEAD_MINUTES * MINUTE;
  const list = await withState((await allSlots()).filter((s) => startOf(s.id) >= from));
  return list.filter((s) => !s.order && (!s.held || s.held === hold));
}

const MAX_SLOTS_AT_ONCE = 600;
// Adds times on every chosen weekday between two dates. Past and overlapping times are left out.
async function addSlots({ from, to, start, end, minutes, days }) {
  const dateOk = (d) => /^20\d\d-\d\d-\d\d$/.test(String(d)) && isSlotId(String(d).replace(/-/g, '') + '0000');
  const mins = (t) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(t)) ? +t.slice(0, 2) * 60 + +t.slice(3) : -1);
  const m = Number(minutes), a = mins(start), b = mins(end);
  if (!dateOk(from) || !dateOk(to) || to < from) return { error: 'dates' };
  if (!Number.isInteger(m) || m < 5 || m > 240) return { error: 'minutes' };
  if (a < 0 || b < 0 || a + m > b) return { error: 'times' };
  const first = startOf(from.replace(/-/g, '') + '0000'), last = startOf(to.replace(/-/g, '') + '0000');
  if (last - first > 92 * 86400000) return { error: 'range' };
  const weekdays = Array.isArray(days) && days.length ? days.map(Number) : [0, 1, 2, 3, 4, 5, 6];

  const existing = await allSlots();
  const taken = existing.map((s) => [startOf(s.id), endOf(s.id, s.m)]);
  const add = [];
  let skipped = 0;
  for (let day = first; day <= last; day += 86400000) {
    if (!weekdays.includes(new Date(day + IST).getUTCDay())) continue;
    for (let t = a; t + m <= b; t += m) {
      const s = day + t * MINUTE, e = s + m * MINUTE;
      if (s <= Date.now() || taken.some(([x, y]) => s < y && e > x)) { skipped++; continue; }
      add.push(idOf(s));
    }
  }
  if (add.length > MAX_SLOTS_AT_ONCE) return { error: 'too_many' };
  const old = existing.filter((s) => endOf(s.id, s.m) < Date.now() - 2 * 86400000).map((s) => s.id);
  const commands = [];
  if (add.length) commands.push(['HSET', SLOTS, ...add.flatMap((id) => [id, String(m)])]);
  if (old.length) commands.push(['HDEL', SLOTS, ...old]);
  if (commands.length) await redis(commands);
  return { added: add.length, skipped };
}

// Takes free times off the list. Booked ones, and ones being paid for, stay.
async function removeSlots(ids) {
  const list = await withState(ids.filter(isSlotId).slice(0, 1000).map((id) => ({ id })));
  const free = list.filter((s) => !s.order && !s.held).map((s) => s.id);
  if (free.length) await redis([['HDEL', SLOTS, ...free]]);
  return { removed: free.length, kept: list.length - free.length };
}

// ---------- Booking a time ----------

// Reserves a time while the patient pays. Returns its minutes, or 0 if it is not free.
async function holdSlot(id, hold) {
  if (!isSlotId(id) || startOf(id) < Date.now() + LEAD_MINUTES * MINUTE) return 0;
  const [got, holder, booked, minutes] = await redis([
    ['SET', holdKey(id), hold, 'NX', 'EX', String(HOLD_SECONDS)],
    ['GET', holdKey(id)], ['GET', bookedKey(id)], ['HGET', SLOTS, id]
  ]);
  const ok = holder === hold && !booked && Number(minutes) > 0;
  if (ok && got !== 'OK') await redis([['EXPIRE', holdKey(id), String(HOLD_SECONDS)]]); // paying again
  if (!ok && got === 'OK') await redis([['DEL', holdKey(id)]]);
  return ok ? Number(minutes) : 0;
}
const releaseHold = (id) => redis([['DEL', holdKey(id)]]);

// Gives a time to a paid order. The first paid order wins; false = someone else has it.
async function bookSlot(id, minutes, orderId) {
  const keep = Math.max(86400, Math.ceil((endOf(id, minutes) - Date.now()) / 1000) + 60 * 86400);
  const [, owner] = await redis([['SET', bookedKey(id), orderId, 'NX', 'EX', String(keep)], ['GET', bookedKey(id)]]);
  return owner === orderId;
}
async function freeSlot(id, orderId) {
  const [owner] = await redis([['GET', bookedKey(id)]]);
  if (owner === orderId) await redis([['DEL', bookedKey(id)]]);
}

module.exports = {
  MINUTE, PAY_MINUTES, EARLY_MINUTES, OVERRUN_MINUTES, isSlotId, startOf, endOf, dayStart, dayText, timeText, slotText,
  allSlots, withState, freeSlots, addSlots, removeSlots, holdSlot, releaseHold, bookSlot, freeSlot
};

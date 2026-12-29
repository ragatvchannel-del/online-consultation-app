// GET /api/slots — the appointment times a patient can choose, grouped by day.
// { required: false } means the doctor has not switched appointment times on.
// ?hold=<token> is the browser's own reservation, so a patient who comes back from the
// payment page still sees the time they were paying for.

const store = require('./_store');
const { freeSlots, dayText, timeText } = require('./_slots');
const { sendJson } = require('./_lib');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  try {
    const settings = await store.getSettings();
    if (!settings.slotsOn || !settings.bookingsOpen) return sendJson(res, 200, { required: false, days: [] });
    const days = [];
    for (const s of await freeSlots(String((req.query && req.query.hold) || ''))) {
      const date = s.id.slice(0, 8);
      let day = days[days.length - 1];
      if (!day || day.date !== date) days.push(day = { date, ...dayText(s.id), slots: [] });
      day.slots.push({ id: s.id, m: s.m, ...timeText(s.id) });
    }
    return sendJson(res, 200, { required: true, days });
  } catch (error) {
    console.error('Reading times failed:', error.message);
    return sendJson(res, 503, { error: 'store' });
  }
};

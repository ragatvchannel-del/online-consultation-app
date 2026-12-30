// Runs once a day (vercel.json, "crons"): plans the reminders for bookings made more than a week
// ahead, plans any that failed at booking time, and checks that wake-ups arrive. Shows nothing
// private and does the work at most once in 5 minutes, so it does not matter who opens it.

const store = require('./_store');
const slots = require('./_slots');
const { wakeIn, planReminder } = require('./_queue');
const { sendJson } = require('./_lib');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  try {
    let queue = 'checked a moment ago';
    if (await store.firstTime('remind-plan', 300)) {
      try {
        const now = Date.now();
        const next = (await slots.allSlots()).filter((s) => slots.startOf(s.id) > now && slots.startOf(s.id) < now + 2 * 86400000);
        for (const s of await slots.withState(next)) if (s.order) await planReminder(s.id);
        await wakeIn(5, 'check-' + now);
        queue = 'ok';
      } catch (e) {
        console.error('Planning reminders failed:', e.message);
        queue = e.message;
      }
    }
    const [woke] = await store.redis([['GET', 'vic:remind:woke']]);
    return sendJson(res, 200, { queue, lastWake: woke ? JSON.parse(woke) : null });
  } catch (error) {
    console.error('Reminder check failed:', error.message);
    return sendJson(res, 503, { error: 'store' });
  }
};

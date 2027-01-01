// Called by Vercel Queues 10 and 5 minutes before a booked time (see vercel.json and _queue.js).
// Sends the reminders that are due now. Each is sent once, so calling this again does nothing.

const store = require('./_store');
const slots = require('./_slots');
const { REMIND_MINUTES, PATIENT_MINUTES, done } = require('./_queue');
const { sendReminder, alertPatient, sendJson } = require('./_lib');

async function sendDue() {
  const now = Date.now();
  const soon = (await slots.allSlots()).filter((s) => slots.startOf(s.id) > now && slots.startOf(s.id) <= now + (REMIND_MINUTES + 1) * slots.MINUTE);
  const booked = (await slots.withState(soon)).filter((s) => s.order);
  let sent = 0;
  for (const s of booked) {
    const b = await store.getBooking(s.order);
    if (!b || b.slot !== s.id || b.slotLost) continue;
    const key = s.order + ':' + s.id;
    if (await store.firstTime('remind:' + key, 86400)) { await sendReminder(b); sent++; }
    if (slots.startOf(s.id) - now <= (PATIENT_MINUTES + 0.5) * slots.MINUTE && await store.firstTime('remind5:' + key, 86400)) { await alertPatient(b); sent++; }
  }
  return sent;
}

module.exports = async function handler(req, res) {
  try {
    const sent = await sendDue();
    let finished;
    try { finished = await done(req.headers); } catch (e) { finished = e.message; console.error('Queue message not closed:', e.message); }
    await store.redis([['SET', 'vic:remind:woke', JSON.stringify({ at: new Date().toISOString(), finished })]]);
    return sendJson(res, 200, { ok: true, sent });
  } catch (error) {
    console.error('Reminders failed:', error.message);
    return sendJson(res, 500, { error: 'server' }); // the queue tries again in a minute
  }
};

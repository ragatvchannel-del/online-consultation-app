// GET /api/verify?order_id=vic_... — asks Cashfree whether this order is paid.
// Only a PAID "vic_" order for its full fee in INR returns the video links.
// POST /api/verify {number, who} — "My Booking": the order of a booking number, if the patient's
// mobile number or name matches. The page then asks for the booking itself as above.
// It also sends the booking emails and saves the booking for the admin panel (each only once).

const store = require('./_store');
const { slotText, endOf, MINUTE, OVERRUN_MINUTES } = require('./_slots');
const { ORDER_RE, cashfree, isPaidConsultation, recordPaidBooking, sendJson } = require('./_lib');

// Until when the home page opens this confirmation again by itself: until the room closes
// after the appointment; a few days if there is no fixed time yet.
function showUntil(order, booking, deleted) {
  if (deleted) return 0;
  if (booking.slot && !booking.slotLost) return endOf(booking.slot, booking.slotMin) + OVERRUN_MINUTES * MINUTE;
  return (Date.parse(order.created_at) || Date.now()) + (booking.slotLost ? 7 : 2) * 86400000;
}

async function find(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const number = String(body.number || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^VIC(?=.{6})/, '').slice(0, 6);
  const who = String(body.who || '').trim().slice(0, 80);
  if (!/^[A-Z2-9]{6}$/.test(number) || who.length < 3) return sendJson(res, 404, { error: 'not_found' });
  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  try {
    const { booking, blocked } = await store.findBooking(number, who, ip);
    if (blocked) return sendJson(res, 429, { error: 'blocked' });
    return booking ? sendJson(res, 200, { orderId: booking.orderId }) : sendJson(res, 404, { error: 'not_found' });
  } catch (error) {
    console.error('Finding a booking failed:', error.message);
    return sendJson(res, 503, { error: 'store' });
  }
}

module.exports = async function handler(req, res) {
  if (req.method === 'POST') return find(req, res);
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  const orderId = String((req.query && req.query.order_id) || '');
  if (!ORDER_RE.test(orderId)) return sendJson(res, 400, { error: 'order_id' });

  let order;
  try {
    order = await cashfree('/orders/' + encodeURIComponent(orderId));
  } catch (error) {
    if (error.status === 404) return sendJson(res, 404, { paid: false, status: 'NOT_FOUND' });
    console.error('Verify failed:', orderId, error.message);
    return sendJson(res, 502, { error: 'gateway' });
  }

  if (!isPaidConsultation(order)) {
    return sendJson(res, 200, { paid: false, status: order.order_status || 'UNKNOWN' });
  }

  const { booking, emailed, deleted } = await recordPaidBooking(order);
  return sendJson(res, 200, {
    paid: true,
    orderId: booking.orderId,
    bookingId: booking.bookingId,
    name: booking.name,
    phone: booking.phone,
    amount: booking.amount,
    // The patient's own link, and the common link for the WhatsApp messages. The doctor link
    // (room owner) goes to the hospital email and the admin panel, never to the patient's browser.
    patientLink: booking.patientLink,
    commonLink: booking.commonLink,
    // The appointment, if the booking has one: { ta, en }. slotLost: it was taken by someone else first.
    when: booking.slot ? slotText(booking.slot, booking.slotMin) : null,
    slotLost: Boolean(booking.slotLost),
    lang: booking.lang === 'ta' ? 'ta' : 'en',
    over: showUntil(order, booking, deleted) < Date.now(),
    emailed
  });
};

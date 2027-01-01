// GET /api/verify?order_id=vic_... — asks Cashfree whether this order is paid.
// Only a PAID "vic_" order for its full fee in INR returns the video links.
// It also sends the booking emails and saves the booking for the admin panel (each only once).

const { slotText, endOf, MINUTE, OVERRUN_MINUTES } = require('./_slots');
const { ORDER_RE, cashfree, isPaidConsultation, recordPaidBooking, sendJson } = require('./_lib');

// Until when the home page opens this confirmation again by itself: until the room closes
// after the appointment; a few days if there is no fixed time yet.
function showUntil(order, booking, deleted) {
  if (deleted) return 0;
  if (booking.slot && !booking.slotLost) return endOf(booking.slot, booking.slotMin) + OVERRUN_MINUTES * MINUTE;
  return (Date.parse(order.created_at) || Date.now()) + (booking.slotLost ? 7 : 2) * 86400000;
}

module.exports = async function handler(req, res) {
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

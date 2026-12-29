// GET /api/verify?order_id=vic_... — asks Cashfree whether this order is paid.
// Only a PAID "vic_" order for its full fee in INR returns the video links.
// It also sends the booking emails and saves the booking for the admin panel (each only once).

const { slotText } = require('./_slots');
const { ORDER_RE, cashfree, isPaidConsultation, recordPaidBooking, sendJson } = require('./_lib');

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

  const { booking, emailed } = await recordPaidBooking(order);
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
    emailed
  });
};

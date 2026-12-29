// POST /api/create-order — starts a Cashfree order for one online consultation.
// The amount is the fee saved in the admin panel, set here on the server; nothing the
// browser sends can change it.

const { cashfree, cashfreeMode, newOrderId, bookingIdOf, sendJson, validEmail } = require('./_lib');
const store = require('./_store');
const slots = require('./_slots');

// Where Cashfree may send the patient back to (the live site, or a Vercel preview for testing)
function siteOrigin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  if (host === 'vigneshhospitals.in' || host === 'www.vigneshhospitals.in') return 'https://vigneshhospitals.in';
  if (/^[a-z0-9-]+\.vercel\.app$/.test(host)) return 'https://' + host;
  return 'https://vigneshhospitals.in';
}

const clean = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function cleanPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length > 10 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });

  const settings = await store.getSettings({ fresh: true });
  if (!settings.bookingsOpen) return sendJson(res, 403, { error: 'closed' });
  const fee = settings.fee;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = clean(body.name, 60);
  const phone = cleanPhone(body.phone);
  const email = clean(body.email, 100);
  const concern = clean(body.concern, 150);
  const lang = body.lang === 'en' ? 'en' : 'ta';

  if (name.length < 2) return sendJson(res, 400, { error: 'name' });
  if (!/^[6-9]\d{9}$/.test(phone)) return sendJson(res, 400, { error: 'phone' });
  if (email && !validEmail(email)) return sendJson(res, 400, { error: 'email' });
  if (!concern) return sendJson(res, 400, { error: 'concern' });

  const origin = siteOrigin(req);
  const orderId = newOrderId();

  // The appointment time is reserved for this browser while the patient pays. Paying again
  // from the same browser (body.hold) keeps the same reservation.
  let slot = '', slotMin = 0, hold = '';
  if (settings.slotsOn) {
    slot = String(body.slot || '');
    if (!slot) return sendJson(res, 400, { error: 'slot_required' });
    hold = /^vic_[A-Z2-9]{14}$/.test(String(body.hold)) ? body.hold : orderId;
    try {
      slotMin = await slots.holdSlot(slot, hold);
    } catch (error) {
      console.error('Reserving the time failed:', error.message);
      return sendJson(res, 502, { error: 'gateway' });
    }
    if (!slotMin) return sendJson(res, 409, { error: 'slot_taken' });
  }
  const tags = { site: 'vigneshhospitals.in', fee: String(fee), lang, ...(slot ? { slot, slotMin: String(slotMin) } : {}) };
  const order = {
    order_id: orderId,
    order_amount: fee,
    order_currency: 'INR',
    customer_details: {
      customer_id: 'vic_p' + phone,
      customer_name: name,
      customer_phone: phone,
      ...(email ? { customer_email: email } : {})
    },
    order_meta: {
      return_url: origin + '/?order_id={order_id}#booking',
      notify_url: origin + '/api/cashfree-webhook'
    },
    order_note: 'Online doctor consultation fee',
    // With an appointment time, the payment page closes before the reservation ends
    ...(slot ? { order_expiry_time: new Date(Date.now() + slots.PAY_MINUTES * 60000 + 19800000).toISOString().slice(0, 19) + '+05:30' } : {}),
    order_tags: { ...tags, concern }
  };

  try {
    let created;
    try {
      created = await cashfree('/orders', { method: 'POST', body: order });
    } catch (error) {
      // If Cashfree refuses the free-text concern tag, try once more without it.
      if (error.status !== 400) throw error;
      console.warn('Retrying order without concern tag:', error.message);
      order.order_tags = tags;
      created = await cashfree('/orders', { method: 'POST', body: order });
      if (store.storeReady()) await store.saveConcern(orderId, concern).catch((e) => console.error('Saving concern failed', orderId, e.message));
    }
    return sendJson(res, 200, {
      orderId,
      bookingId: bookingIdOf(orderId),
      amount: fee,
      paymentSessionId: created.payment_session_id,
      mode: cashfreeMode(),
      hold
    });
  } catch (error) {
    console.error('Create order failed:', error.message);
    if (slot) await slots.releaseHold(slot).catch(() => {});
    return sendJson(res, 502, { error: 'gateway' });
  }
};

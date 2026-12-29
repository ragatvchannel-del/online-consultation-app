// POST /api/cashfree-webhook — Cashfree calls this after a payment, even if the patient
// closed the page. The message is only a hint: we ask Cashfree again for the order, so a
// forged or repeated call can never confirm an unpaid booking. Orders that are not this
// site's ("vic_") are ignored.

const crypto = require('node:crypto');
const { ORDER_RE, cashfree, isPaidConsultation, bookingFromOrder, sendBookingEmails, sendJson } = require('./_lib');

// Read the exact bytes Cashfree sent (the signature is over them). Touch req.body only as a
// fallback, because on Vercel reading req.body parses (and uses up) the request stream.
async function readRaw(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (chunks.length) return Buffer.concat(chunks).toString('utf8');
  const body = req.body;
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  return body ? JSON.stringify(body) : '';
}

function signatureOk(raw, timestamp, signature) {
  const secret = (process.env.CASHFREE_SECRET_KEY || '').trim();
  if (!secret || !timestamp || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(timestamp + raw).digest('base64');
  const a = Buffer.from(String(signature));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });

  const raw = await readRaw(req);
  if (!signatureOk(raw, req.headers['x-webhook-timestamp'], req.headers['x-webhook-signature'])) {
    // Not trusted, but harmless: we still only act on what Cashfree's API itself says.
    console.warn('Webhook signature did not match; checking the order with Cashfree anyway');
  }

  let event = {};
  try { event = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { error: 'bad body' }); }
  const orderId = event && event.data && event.data.order && event.data.order.order_id;
  if (typeof orderId !== 'string' || !ORDER_RE.test(orderId)) return sendJson(res, 200, { ok: true, ignored: true });

  try {
    const order = await cashfree('/orders/' + encodeURIComponent(orderId));
    if (isPaidConsultation(order)) await sendBookingEmails(bookingFromOrder(order));
    return sendJson(res, 200, { ok: true });
  } catch (error) {
    console.error('Webhook check failed:', orderId, error.message);
    return sendJson(res, 503, { error: 'try again' }); // Cashfree will retry later
  }
};

// Read the raw body ourselves (needed for the signature check)
module.exports.config = { api: { bodyParser: false } };

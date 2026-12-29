// GET /join?o=<order id>&w=p|d|c&k=<signature>  (vercel.json sends /join here)
// Opens the video call for a paid booking:
//   1. checks the link's signature (so links cannot be guessed or changed),
//   2. asks Cashfree that the order is a paid consultation,
//   3. makes (or reuses) the booking's private Daily room and a personal join token,
//   4. sends the browser to the room. The doctor joins as the room owner.
//      The common link (w=c) is for patient and doctor alike: Daily asks each for their name.
// If Daily is not set up or does not answer, it shows a page with the WhatsApp button.

const { ORDER_RE, LINK_DAYS, cashfree, isPaidConsultation, joinKeyOk, dailyRoomName, bookingIdOf, DOCTOR_NAME } = require('./_lib');
const { dailyReady, ensureRoom, joinUrl } = require('./_daily');
const { getSettings } = require('./_store');

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function page(res, status, titleTa, titleEn, textTa, textEn) {
  const s = await getSettings();
  const wa = s.whatsapp;
  const html = `<!doctype html><html lang="ta"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Video call — Vignesh Hospital</title><link rel="icon" href="/favicon-32.png">
<style>body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Tamil",Arial,sans-serif;background:#FBF9F4;color:#062E22}
.box{max-width:520px;margin:40px auto;background:#fff;border:1px solid #e8dcb0;border-radius:16px;padding:24px;text-align:center}
h1{font-size:20px;margin:8px 0}p{font-size:15px;line-height:1.5;color:#374151}.en{color:#6b7280;font-size:14px}
a.b{display:inline-block;margin:6px;padding:12px 18px;border-radius:12px;font-weight:700;text-decoration:none}
.wa{background:#16a34a;color:#fff}.again{background:#0B4F3A;color:#F3DF9B}</style></head><body>
<div class="box"><img src="/favicon-192.png" alt="Vignesh Online Consultation" width="120" height="120">
<h1>${escapeHtml(titleTa)}</h1><p>${escapeHtml(textTa)}</p>
<p class="en"><b>${escapeHtml(titleEn)}</b><br>${escapeHtml(textEn)}</p>
<a class="b again" href="javascript:location.reload()">↻ மீண்டும் முயற்சி / Try again</a>
<a class="b wa" href="https://wa.me/91${wa}">💬 WhatsApp +91 ${wa.slice(0, 5)} ${wa.slice(5)}</a></div></body></html>`;
  res.statusCode = status;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-robots-tag', 'noindex');
  res.end(html);
}

function redirect(res, url) {
  res.statusCode = 302;
  res.setHeader('location', url);
  res.setHeader('cache-control', 'no-store');
  res.setHeader('referrer-policy', 'no-referrer');
  res.end();
}

module.exports = async function handler(req, res) {
  const q = req.query || {};
  const orderId = String(q.o || '');
  const who = ['p', 'd', 'c'].includes(q.w) ? q.w : '';

  if (!ORDER_RE.test(orderId) || !who || !joinKeyOk(orderId, who, q.k)) {
    return page(res, 404, 'இந்த லிங்க் சரியாக இல்லை', 'This link is not valid',
      'லிங்கை முழுமையாக காப்பி செய்தீர்களா என்று பார்க்கவும், அல்லது எங்களை WhatsApp-ல் தொடர்பு கொள்ளவும்.',
      'Please check that the whole link was copied, or message us on WhatsApp.');
  }

  let order;
  try {
    order = await cashfree('/orders/' + encodeURIComponent(orderId));
  } catch (error) {
    console.error('Join: Cashfree check failed', orderId, error.message);
    return page(res, 503, 'சிறிது நேரம் கழித்து முயற்சிக்கவும்', 'Please try again in a moment',
      'பேமெண்ட்டைச் சரிபார்க்க முடியவில்லை. ஒரு நிமிடம் கழித்து மீண்டும் முயற்சிக்கவும்.',
      'We could not check the payment just now. Please try again in a minute.');
  }
  if (!isPaidConsultation(order)) {
    return page(res, 403, 'பேமெண்ட் உறுதியாகவில்லை', 'Payment not confirmed',
      'இந்த முன்பதிவுக்கான பேமெண்ட் இன்னும் உறுதியாகவில்லை. உதவிக்கு WhatsApp செய்யவும்.',
      'The payment for this booking is not confirmed yet. Please message us on WhatsApp for help.');
  }

  const madeAt = Date.parse(order.created_at || '') || Date.now();
  const linkEnds = Math.floor(madeAt / 1000) + LINK_DAYS * 86400;
  const now = Math.floor(Date.now() / 1000);
  if (now >= linkEnds) {
    return page(res, 410, 'இந்த லிங்கின் காலம் முடிந்தது', 'This link has expired',
      `வீடியோ லிங்க் பணம் செலுத்திய நாளிலிருந்து ${LINK_DAYS} நாட்கள் மட்டுமே வேலை செய்யும். புதிய நேரத்திற்கு WhatsApp செய்யவும்.`,
      `Video links work for ${LINK_DAYS} days after payment. Please message us on WhatsApp for a new time.`);
  }

  const name = String((order.customer_details && order.customer_details.customer_name) || 'Patient');
  const displayName = who === 'c' ? '' : who === 'd' ? DOCTOR_NAME : name + ' - ' + bookingIdOf(orderId);

  try {
    if (!dailyReady()) throw new Error('DAILY_API_KEY or DAILY_DOMAIN is not set');
    const room = await ensureRoom(dailyRoomName(orderId), linkEnds);
    const url = await joinUrl(room, { userName: displayName, owner: who === 'd', exp: Math.min(now + 4 * 3600, linkEnds) });
    return redirect(res, url);
  } catch (error) {
    console.error('Join: Daily failed', orderId, error.message);
    return page(res, 503, 'வீடியோ அறையைத் திறக்க முடியவில்லை', 'The video room could not be opened',
      'ஒரு நிமிடம் கழித்து மீண்டும் முயற்சிக்கவும். தொடர்ந்தால் WhatsApp செய்யவும்; டாக்டர் WhatsApp வீடியோ காலில் அழைப்பார்.',
      'Please try again in a minute. If it keeps failing, message us on WhatsApp and the doctor will call you on WhatsApp video.');
  }
};

// GET /join?o=<order id>&w=p|d|c&k=<signature>[&as=p|d][&go=1]  (vercel.json sends /join here)
// Opens the video call for a paid booking:
//   1. checks the link's signature (so links cannot be guessed or changed),
//   2. asks Cashfree that the order is a paid consultation,
//   3. checks the appointment time: before it and after it the patient and common links only
//      show a page with the time. The doctor's own link (hospital email, admin panel) always opens.
//   4. the common link (w=c) asks "patient or doctor?"; the others go straight on (go=1).
//      WhatsApp and email programs that only look at a link never get as far as go=1,
//   5. tells the other side that this person has come (email + notification),
//   6. makes (or reuses) the booking's private Daily room and a personal join token, and sends
//      the browser there. Only the doctor's own link gives the room owner's rights.
// If Daily is not set up or does not answer, it shows a page with the WhatsApp button.

const { ORDER_RE, LINK_DAYS, cashfree, isPaidConsultation, joinKeyOk, dailyRoomName, bookingIdOf, bookingFromOrder, tellOther, DOCTOR_NAME } = require('./_lib');
const { dailyReady, ensureRoom, joinUrl } = require('./_daily');
const { getSettings, getBooking } = require('./_store');
const slots = require('./_slots');

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// extra.buttons: HTML shown instead of the "Try again" button; extra.script: a script for the page
async function page(res, status, titleTa, titleEn, textTa, textEn, extra = {}) {
  const s = await getSettings();
  const wa = s.whatsapp;
  const again = '<a class="b again" href="javascript:location.reload()">↻ மீண்டும் முயற்சி / Try again</a>';
  const html = `<!doctype html><html lang="ta"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Video call — Vignesh Hospital</title><link rel="icon" href="/favicon-32.png">
<style>body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Tamil",Arial,sans-serif;background:#FBF9F4;color:#062E22}
.box{max-width:520px;margin:40px auto;background:#fff;border:1px solid #e8dcb0;border-radius:16px;padding:24px;text-align:center}
h1{font-size:20px;margin:8px 0}p{font-size:15px;line-height:1.5;color:#374151}.en{color:#6b7280;font-size:14px}
a.b{display:inline-block;margin:6px;padding:12px 18px;border-radius:12px;font-weight:700;text-decoration:none}
.wa{background:#16a34a;color:#fff}.again{background:#0B4F3A;color:#F3DF9B}.big{display:block;margin:12px 0;padding:18px;font-size:18px}
.bell{border:1px solid #0B4F3A;background:#fff;color:#0B4F3A;font:inherit;font-weight:700;padding:12px 18px;border-radius:12px;margin:6px;cursor:pointer}</style></head><body>
<div class="box"><img src="/favicon-192.png" alt="Vignesh Online Consultation" width="120" height="120">
<h1>${escapeHtml(titleTa)}</h1><p>${escapeHtml(textTa)}</p>
<p class="en"><b>${escapeHtml(titleEn)}</b><br>${escapeHtml(textEn)}</p>
${extra.buttons === undefined ? again : extra.buttons}
<a class="b wa" href="https://wa.me/91${wa}">💬 WhatsApp +91 ${wa.slice(0, 5)} ${wa.slice(5)}</a></div>${extra.script || ''}</body></html>`;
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

// "Tell me when the doctor joins": a button that switches notifications on for this device
const bell = '<div><button class="bell" id="bell" type="button">🔔 டாக்டர் வந்ததும் எனக்கு அறிவிக்கவும் / Notify me when the doctor joins</button></div>';
const bellScript = (orderId, who, key) => `<script src="/notify.js"></script><script>
document.getElementById('bell').onclick=async function(){var b=this;b.disabled=true;
var r=await vicNotify.enable(async function(sub){return (await fetch('/api/push',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({o:'${orderId}',w:'${who}',k:'${key}',sub:sub})})).ok});
b.disabled=r==='on';b.textContent={on:'✓ அறிவிப்பு இயக்கப்பட்டது / Notifications are on',blocked:'அறிவிப்பு தடுக்கப்பட்டுள்ளது; browser settings-ல் அனுமதிக்கவும் / Blocked: allow notifications in browser settings',unsupported:'இந்த browser-ல் அறிவிப்பு வராது (iPhone: முதலில் App-ஐ நிறுவவும்) / Not available in this browser (iPhone: install the app first)',failed:'முடியவில்லை, மீண்டும் தட்டவும் / Did not work, tap again'}[r]};
</script>`;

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

  // The time in the admin panel counts (the doctor may have changed it), then the one paid for
  const booking = bookingFromOrder(order);
  try {
    const saved = await getBooking(orderId);
    if (saved) Object.assign(booking, { slot: saved.slot || '', slotMin: saved.slotMin || 0, slotLost: Boolean(saved.slotLost) });
  } catch (error) {
    console.error('Join: reading the booking failed', orderId, error.message);
  }

  const now = Math.floor(Date.now() / 1000);
  const doctorLink = who === 'd';
  let roomEnds;
  let otherCanJoin = true; // do not call the patient while their link is still closed
  if (booking.slot) {
    const starts = slots.startOf(booking.slot), ends = slots.endOf(booking.slot, booking.slotMin);
    const opens = starts - slots.EARLY_MINUTES * slots.MINUTE;
    const when = slots.slotText(booking.slot, booking.slotMin);
    roomEnds = Math.floor(ends / 1000) + slots.OVERRUN_MINUTES * 60;
    if (doctorLink) {
      roomEnds = Math.max(roomEnds, now + 3600);
      otherCanJoin = !booking.slotLost && Date.now() >= opens && Date.now() < ends;
    }
    else if (booking.slotLost) {
      return page(res, 403, 'உங்களுக்குப் புதிய நேரம் வழங்கப்படும்', 'You will be given a new time',
        'நீங்கள் தேர்ந்தெடுத்த நேரம் வேறொருவருக்குப் பதிவாகிவிட்டது. புதிய நேரம் முடிவானதும் இந்த லிங்க் வேலை செய்யும். விவரங்களுக்கு WhatsApp செய்யவும்.',
        'The time you chose was taken by someone else. This link will work once your new time is fixed. Message us on WhatsApp for details.');
    } else if (Date.now() < opens) {
      const wait = opens - Date.now();
      return page(res, 200, 'உங்கள் ஆலோசனை நேரம்: ' + when.ta, 'Your consultation: ' + when.en,
        `இந்த லிங்க் அந்த நேரத்தில் மட்டும் வேலை செய்யும்; ${slots.EARLY_MINUTES} நிமிடம் முன்பே திறக்கும். அப்போது இதே லிங்கை மீண்டும் திறக்கவும்.`,
        `This link works only at that time; it opens ${slots.EARLY_MINUTES} minutes early. Please open the same link again then.`,
        {
          buttons: bell,
          script: bellScript(orderId, who, String(q.k)) + (wait < 12 * 3600000 ? `<script>setTimeout(function(){location.reload()},${wait + 1500})</script>` : '')
        });
    } else if (Date.now() >= ends) {
      return page(res, 410, 'உங்கள் ஆலோசனை நேரம் முடிந்தது', 'Your consultation time is over',
        `உங்கள் நேரம்: ${when.ta}. இந்த லிங்க் இனி வேலை செய்யாது. புதிய நேரத்திற்கு WhatsApp செய்யவும்.`,
        `Your time was ${when.en}. This link no longer works. Please message us on WhatsApp for a new time.`, { buttons: '' });
    }
  } else {
    const madeAt = Date.parse(order.created_at || '') || Date.now();
    roomEnds = Math.floor(madeAt / 1000) + LINK_DAYS * 86400;
  }
  if (now >= roomEnds) {
    return page(res, 410, 'இந்த லிங்கின் காலம் முடிந்தது', 'This link has expired',
      `வீடியோ லிங்க் பணம் செலுத்திய நாளிலிருந்து ${LINK_DAYS} நாட்கள் மட்டுமே வேலை செய்யும். புதிய நேரத்திற்கு WhatsApp செய்யவும்.`,
      `Video links work for ${LINK_DAYS} days after payment. Please message us on WhatsApp for a new time.`);
  }

  const here = `/join?o=${orderId}&w=${who}&k=${encodeURIComponent(q.k)}`;
  const as = who === 'c' ? (['p', 'd'].includes(q.as) ? q.as : '') : who;
  if (!as) {
    return page(res, 200, 'நீங்கள் யார்?', 'Who are you?', 'சரியான பொத்தானைத் தட்டவும்; வீடியோ கால் உடனே திறக்கும்.', 'Tap your button and the video call opens.', {
      buttons: `<a class="b again big" href="${escapeHtml(here)}&amp;as=p&amp;go=1">🙋 நான் நோயாளி / I am the patient</a>
<a class="b again big" href="${escapeHtml(here)}&amp;as=d&amp;go=1">👨‍⚕️ நான் டாக்டர் / I am the doctor</a>`
    });
  }
  if (q.go !== '1') {
    return page(res, 200, 'வீடியோ கால் திறக்கிறது...', 'Opening the video call...', 'தானாகத் திறக்கவில்லை என்றால் கீழே தட்டவும்.', 'If it does not open by itself, tap below.', {
      buttons: `<a class="b again big" href="${escapeHtml(here)}&amp;go=1">🎥 வீடியோ காலில் இணைய / Join the call</a>`,
      script: `<script>location.replace(${JSON.stringify(here + '&go=1').replace(/</g, '\\u003c')})</script>`
    });
  }

  const displayName = as === 'd' ? DOCTOR_NAME : booking.name + ' - ' + bookingIdOf(orderId);

  try {
    if (!dailyReady()) throw new Error('DAILY_API_KEY or DAILY_DOMAIN is not set');
    const room = await ensureRoom(dailyRoomName(orderId), roomEnds);
    const [url] = await Promise.all([
      joinUrl(room, { userName: displayName, owner: doctorLink, exp: Math.min(now + 4 * 3600, roomEnds) }),
      otherCanJoin && tellOther(booking, as)
    ]);
    return redirect(res, url);
  } catch (error) {
    console.error('Join: Daily failed', orderId, error.message);
    return page(res, 503, 'வீடியோ அறையைத் திறக்க முடியவில்லை', 'The video room could not be opened',
      'ஒரு நிமிடம் கழித்து மீண்டும் முயற்சிக்கவும். தொடர்ந்தால் WhatsApp செய்யவும்; டாக்டர் WhatsApp வீடியோ காலில் அழைப்பார்.',
      'Please try again in a minute. If it keeps failing, message us on WhatsApp and the doctor will call you on WhatsApp video.');
  }
};

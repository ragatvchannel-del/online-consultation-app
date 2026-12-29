// Shared server code for the ₹199 online consultation payment (Cashfree) and emails (Resend).
// Files in /api whose names start with "_" are not public endpoints.
// Secrets come only from Vercel environment variables; nothing secret is in this file.

const crypto = require('node:crypto');
const store = require('./_store');

const FEE = 199;                       // fee of orders made before the fee became an admin setting
const ORDER_PREFIX = 'vic_';           // this site's orders; the hospital software uses "vh_"
const ORDER_RE = /^vic_[A-Z2-9]{14}$/;
const API_VERSION = '2023-08-01';
const DOCTOR_NAME = 'Dr. R. Ragavendra Balaji';
const formatWhatsapp = (digits) => '+91 ' + digits.slice(0, 5) + ' ' + digits.slice(5);

function env(name) {
  const value = (process.env[name] || '').trim();
  if (!value) throw new Error(name + ' is not set');
  return value;
}

function cashfreeMode() {
  return env('CASHFREE_ENV').toLowerCase() === 'production' ? 'production' : 'sandbox';
}

function cashfreeBase() {
  return cashfreeMode() === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
}

async function cashfree(path, options = {}) {
  const response = await fetch(cashfreeBase() + path, {
    method: options.method || 'GET',
    headers: {
      'x-client-id': env('CASHFREE_APP_ID'),
      'x-client-secret': env('CASHFREE_SECRET_KEY'),
      'x-api-version': API_VERSION,
      'content-type': 'application/json',
      accept: 'application/json'
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text }; }
  if (!response.ok) {
    const error = new Error('Cashfree ' + response.status + ': ' + (data.message || 'request failed'));
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return data;
}

// Random code without look-alike characters (no 0/O, 1/I)
function randomCode(length) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length * 2);
  let out = '';
  for (const b of bytes) {
    if (b < 256 - (256 % alphabet.length)) out += alphabet[b % alphabet.length];
    if (out.length === length) return out;
  }
  return out + randomCode(length - out.length);
}

const newOrderId = () => ORDER_PREFIX + randomCode(14);
const bookingIdOf = (orderId) => 'VIC-' + orderId.slice(4, 10);

// ---------- Video links ----------
// Every booking gets two links on this site: /join?o=<order>&w=p (patient) and &w=d (doctor),
// signed with a server secret so they cannot be guessed or changed. Opening one checks with
// Cashfree that the booking is paid, then opens the booking's private Daily room
// (api/join.js). Links work for LINK_DAYS days after the order was made.
const LINK_DAYS = 30;

function joinKey(orderId, who) {
  return crypto.createHmac('sha256', env('CASHFREE_SECRET_KEY')).update('join:' + who + ':' + orderId).digest('base64url').slice(0, 16);
}

function joinKeyOk(orderId, who, key) {
  const a = Buffer.from(String(key || ''));
  const b = Buffer.from(joinKey(orderId, who));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const dailyRoomName = (orderId) => 'vic-' + orderId.slice(4).toLowerCase();

// The site the order was made from (live site, or a Vercel preview while testing).
function siteOriginOf(order) {
  try {
    const host = new URL(order.order_meta.return_url).host.toLowerCase();
    if (host === 'vigneshhospitals.in' || host === 'www.vigneshhospitals.in') return 'https://vigneshhospitals.in';
    if (/^[a-z0-9-]+\.vercel\.app$/.test(host)) return 'https://' + host;
  } catch {}
  return 'https://vigneshhospitals.in';
}

function videoLinks(orderId, origin) {
  const link = (who) => origin + '/join?o=' + orderId + '&w=' + who + '&k=' + joinKey(orderId, who);
  const patientLink = link('p');
  return { room: dailyRoomName(orderId), videoLink: patientLink, patientLink, doctorLink: link('d') };
}

// Jitsi room for the same booking: used only if Daily is not set up (DAILY_API_KEY/DAILY_DOMAIN).
function jitsiLinks(orderId, patientName) {
  const digest = crypto.createHmac('sha256', env('CASHFREE_SECRET_KEY')).update('room:' + orderId).digest('base64url');
  const room = 'VigneshHospital-' + bookingIdOf(orderId) + '-' + digest.replace(/[^A-Za-z0-9]/g, '').slice(0, 22);
  const base = 'https://meet.jit.si/' + room;
  // Jitsi reads these settings from the part after "#"; values are JSON.
  const withSettings = (settings) => base + '#' + Object.entries(settings)
    .map(([key, value]) => key + '=' + encodeURIComponent(JSON.stringify(value))).join('&');
  return {
    room,
    videoLink: base,
    patientLink: withSettings({
      'config.prejoinConfig.enabled': true,
      'config.lobby.autoKnock': true,
      'userInfo.displayName': (patientName || 'Patient') + ' - ' + bookingIdOf(orderId)
    }),
    doctorLink: withSettings({ 'config.prejoinConfig.enabled': true, 'userInfo.displayName': DOCTOR_NAME })
  };
}

// The fee this order was created for. Only our server makes "vic_" orders (with the secret
// key) and it records the fee in the order's tags; older orders were all ₹199.
function orderFee(order) {
  const tagged = Number(order && order.order_tags && order.order_tags.fee);
  return Number.isInteger(tagged) && tagged > 0 ? tagged : FEE;
}

// The one rule that unlocks a booking: a PAID order of this site, for its full fee, in INR.
function isPaidConsultation(order) {
  return Boolean(order) &&
    typeof order.order_id === 'string' && ORDER_RE.test(order.order_id) &&
    order.order_status === 'PAID' &&
    Number(order.order_amount) === orderFee(order) &&
    order.order_currency === 'INR';
}

function bookingFromOrder(order) {
  const customer = order.customer_details || {};
  const tags = order.order_tags || {};
  const name = String(customer.customer_name || 'Patient');
  return {
    orderId: order.order_id,
    bookingId: bookingIdOf(order.order_id),
    name,
    phone: String(customer.customer_phone || ''),
    email: String(customer.customer_email || ''),
    concern: String(tags.concern || ''),
    lang: tags.lang === 'en' ? 'en' : 'ta',
    amount: Number(order.order_amount),
    ...videoLinks(order.order_id, siteOriginOf(order))
  };
}

// ---------- Email (Resend) ----------

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const validEmail = (s) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(s || ''));

function fromAddress() {
  const raw = (process.env.EMAIL_FROM || '').trim();
  return /<[^\s@<>]+@[^\s@<>]+>$/.test(raw) || validEmail(raw) ? raw : 'Vignesh Hospital <online@vigneshhospitals.in>';
}

async function sendEmail({ to, subject, html, text, replyTo, idempotencyKey }) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + env('RESEND_API_KEY'),
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey
    },
    body: JSON.stringify({ from: fromAddress(), to: [to], subject, html, text, reply_to: replyTo || undefined })
  });
  // 409: the same email is already being sent (page and webhook at the same moment) — fine.
  if (!response.ok && response.status !== 409) {
    const body = await response.text();
    throw new Error('Resend ' + response.status + ': ' + body.slice(0, 200));
  }
}

function layout(title, bodyHtml, help) {
  return `<!doctype html><html><body style="margin:0;background:#FBF9F4;font-family:Arial,Helvetica,sans-serif;color:#062E22">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<div style="background:#0B4F3A;color:#F3DF9B;border-radius:14px 14px 0 0;padding:16px 20px;font-weight:bold;font-size:18px">Vignesh Hospital, Salem</div>
<div style="background:#ffffff;border:1px solid #e8dcb0;border-top:0;border-radius:0 0 14px 14px;padding:20px">
<h1 style="font-size:20px;margin:0 0 14px">${escapeHtml(title)}</h1>${bodyHtml}</div>
<p style="font-size:12px;color:#6b7280;margin-top:14px">Vignesh Hospital, No. 220/135, 2nd Agraharam, Car Street, Salem, Tamil Nadu 636001 · Hospital: +91 96263 61797 · Online consultation WhatsApp: ${help}<br>
Online payment on this site is only for the doctor consultation fee. Medicines are not sold or paid for on this website.</p>
</div></body></html>`;
}

const row = (label, value) => `<tr><td style="padding:6px 10px 6px 0;color:#6b7280;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td><td style="padding:6px 0;font-weight:bold">${value}</td></tr>`;
const button = (href, label) => `<p style="margin:18px 0"><a href="${escapeHtml(href)}" style="display:inline-block;background:#0B4F3A;color:#F3DF9B;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:10px">${escapeHtml(label)}</a></p>`;

function hospitalEmail(b) {
  const subject = `New online booking ${b.bookingId}: ${b.name} (₹${b.amount} paid)`;
  const html = layout('New online consultation booking (paid)', `
<table style="border-collapse:collapse;font-size:14px">
${row('Booking ID', escapeHtml(b.bookingId))}
${row('Patient', escapeHtml(b.name))}
${row('WhatsApp / phone', `<a href="https://wa.me/91${escapeHtml(b.phone)}">+91 ${escapeHtml(b.phone)}</a>`)}
${b.email ? row('Email', escapeHtml(b.email)) : ''}
${b.concern ? row('Concern', escapeHtml(b.concern)) : ''}
${row('Payment', `₹${b.amount} paid online (Cashfree) ✅`)}
${row('Cashfree order', escapeHtml(b.orderId))}
</table>
${button(b.doctorLink, 'Open doctor video link')}
<p style="font-size:13px;word-break:break-all;color:#374151">Doctor link: ${escapeHtml(b.doctorLink)}</p>
<div style="font-size:13px;background:#FBF9F4;border:1px solid #e8dcb0;border-radius:10px;padding:12px;margin-top:12px">
<b>Video call:</b> open the doctor link at the consultation time (no sign-in needed). It is a private room: only ${escapeHtml(b.name)} (${escapeHtml(b.bookingId)}) with the patient link, and you with this link, can enter. Links work for ${LINK_DAYS} days after payment. The doctor link is also in the admin panel.</div>
<p style="font-size:13px;word-break:break-all;color:#6b7280">Patient link (already shown to the patient${b.email ? ' and emailed' : ''}): ${escapeHtml(b.patientLink)}</p>`, b.help);
  const text = `New online booking ${b.bookingId}\nPatient: ${b.name}\nPhone: +91 ${b.phone}\n${b.email ? 'Email: ' + b.email + '\n' : ''}${b.concern ? 'Concern: ' + b.concern + '\n' : ''}Payment: ₹${b.amount} paid (Cashfree order ${b.orderId})\n\nDoctor link: ${b.doctorLink}\nPatient link: ${b.patientLink}`;
  return { subject, html, text };
}

function patientEmail(b) {
  const ta = b.lang === 'ta';
  const subject = ta
    ? `முன்பதிவு உறுதி — விக்னேஷ் ஹாஸ்பிடல் ஆன்லைன் ஆலோசனை (${b.bookingId})`
    : `Booking confirmed: Vignesh Hospital online consultation (${b.bookingId})`;
  const html = layout(ta ? 'உங்கள் ஆன்லைன் ஆலோசனை உறுதிசெய்யப்பட்டது' : 'Your online consultation is confirmed', `
<p style="font-size:15px">${ta ? 'வணக்கம்' : 'Hello'} ${escapeHtml(b.name)},</p>
<p style="font-size:14px">${ta
    ? `டாக்டர் R. ராகவேந்திர பாலாஜி அவர்களுடனான உங்கள் ஆன்லைன் வீடியோ ஆலோசனை உறுதிசெய்யப்பட்டது. ₹${b.amount} கட்டணம் பெறப்பட்டது.`
    : `Your online video consultation with ${DOCTOR_NAME} is confirmed. We have received your ₹${b.amount} payment.`}</p>
<table style="border-collapse:collapse;font-size:14px">
${row('Booking ID', escapeHtml(b.bookingId))}
${row(ta ? 'கட்டணம்' : 'Fee', `₹${b.amount} ✅`)}
${row(ta ? 'பேமெண்ட் எண்' : 'Payment reference', escapeHtml(b.orderId))}
</table>
${button(b.patientLink, ta ? 'வீடியோ காலில் இணைய' : 'Join the video call')}
<p style="font-size:13px;word-break:break-all;color:#374151">${escapeHtml(b.patientLink)}</p>
<div style="font-size:13px;background:#FBF9F4;border:1px solid #e8dcb0;border-radius:10px;padding:12px;margin-top:12px">${ta
    ? `ஆலோசனை நேரத்தில் லிங்கை திறந்து, கேமரா மற்றும் மைக்கை அனுமதித்து “Join” அழுத்தவும். டாக்டர் உங்களுடன் இணைவார். App எதுவும் தேவையில்லை. இந்த லிங்க் பணம் செலுத்திய நாளிலிருந்து ${LINK_DAYS} நாட்கள் வேலை செய்யும். உதவிக்கு WhatsApp: ${b.help}`
    : `At your consultation time, open the link, allow camera and microphone, and tap “Join”. The doctor will join you. No app is needed. The link works for ${LINK_DAYS} days after payment. For help, WhatsApp ${b.help}.`}</div>
<p style="font-size:12px;color:#6b7280">${ta
    ? 'இந்த லிங்கை மற்றவர்களுடன் பகிர வேண்டாம். அவசர நிலைகளில் 108-ஐ அழைக்கவும்.'
    : 'Please do not share this link. For emergencies, call 108.'} <a href="https://vigneshhospitals.in/policy.html">${ta ? 'கொள்கைகள்' : 'Policies'}</a></p>`, b.help);
  const text = ta
    ? `வணக்கம் ${b.name},\nஉங்கள் ஆன்லைன் ஆலோசனை உறுதிசெய்யப்பட்டது. Booking ID: ${b.bookingId}\nகட்டணம்: ₹${b.amount}\nவீடியோ கால் லிங்க்: ${b.patientLink}\nஉதவிக்கு WhatsApp: ${b.help}`
    : `Hello ${b.name},\nYour online consultation is confirmed. Booking ID: ${b.bookingId}\nFee: ₹${b.amount}\nVideo call link: ${b.patientLink}\nHelp (WhatsApp): ${b.help}`;
  return { subject, html, text };
}

// Sends both emails for a paid booking. Safe to call many times: Resend's idempotency key
// makes repeat calls within 24 hours send nothing new. Returns which emails went out.
async function sendBookingEmails(b) {
  const result = { hospital: false, patient: false };
  const settings = await store.getSettings();
  b = Object.assign({ help: formatWhatsapp(settings.whatsapp) }, b);
  const hospitalTo = settings.hospitalEmail || (process.env.HOSPITAL_EMAIL || '').trim();
  const jobs = [];
  if (validEmail(hospitalTo)) {
    const m = hospitalEmail(b);
    jobs.push(sendEmail({ to: hospitalTo, ...m, replyTo: validEmail(b.email) ? b.email : undefined, idempotencyKey: 'vic-hospital-' + b.orderId })
      .then(() => { result.hospital = true; }, (e) => console.error('Hospital email failed', b.orderId, e.message)));
  } else {
    console.error('HOSPITAL_EMAIL is missing or invalid');
  }
  if (validEmail(b.email)) {
    const m = patientEmail(b);
    jobs.push(sendEmail({ to: b.email, ...m, replyTo: validEmail(hospitalTo) ? hospitalTo : undefined, idempotencyKey: 'vic-patient-' + b.orderId })
      .then(() => { result.patient = true; }, (e) => console.error('Patient email failed', b.orderId, e.message)));
  }
  await Promise.all(jobs);
  return result;
}

// Everything that happens once a payment is confirmed (from the page check or the webhook):
// the emails (sent once) and the booking record for the admin panel (saved once).
async function recordPaidBooking(order) {
  const booking = bookingFromOrder(order);
  const [emailed] = await Promise.all([
    sendBookingEmails(booking),
    store.saveBooking(booking).catch((e) => console.error('Saving booking failed', booking.orderId, e.message))
  ]);
  return { booking, emailed };
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(data));
}

module.exports = {
  FEE, ORDER_RE, LINK_DAYS, joinKeyOk, dailyRoomName, jitsiLinks, DOCTOR_NAME, cashfree, cashfreeMode, newOrderId, bookingIdOf, isPaidConsultation, orderFee,
  bookingFromOrder, sendBookingEmails, recordPaidBooking, sendJson, validEmail, hospitalEmail, patientEmail, env
};

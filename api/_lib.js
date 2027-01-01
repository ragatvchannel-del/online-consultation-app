// Shared server code for the ₹199 online consultation payment (Cashfree) and emails (Resend).
// Files in /api whose names start with "_" are not public endpoints.
// Secrets come only from Vercel environment variables; nothing secret is in this file.

const crypto = require('node:crypto');
const store = require('./_store');
const slots = require('./_slots');
const push = require('./_push');
const { planReminder } = require('./_queue');
const telegram = require('./_telegram');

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
// Every booking gets three links on this site, all to the same room: /join?o=<order>&w=p (patient),
// &w=d (doctor, room owner) and &w=c (common: the one in the WhatsApp messages, for both),
// signed with a server secret so they cannot be guessed or changed. Opening one checks with
// Cashfree that the booking is paid, then opens the booking's private Daily room
// (api/join.js). A booking with an appointment time can be joined only at that time; one
// without (the doctor has not switched times on) for LINK_DAYS days after the order was made.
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
  return { room: dailyRoomName(orderId), videoLink: patientLink, patientLink, doctorLink: link('d'), commonLink: link('c') };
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
    slot: slots.isSlotId(tags.slot) && Number(tags.slotMin) > 0 ? tags.slot : '',
    slotMin: Number(tags.slotMin) || 0,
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
<div style="background:#0B4F3A;color:#F3DF9B;border-radius:14px 14px 0 0;padding:16px 20px;font-weight:bold;font-size:18px"><img src="https://vigneshhospitals.in/logo.png" alt="" width="44" height="44" style="border-radius:22px;background:#ffffff;vertical-align:middle;margin-right:12px">Vignesh Hospital, Salem</div>
<div style="background:#ffffff;border:1px solid #e8dcb0;border-top:0;border-radius:0 0 14px 14px;padding:20px">
<h1 style="font-size:20px;margin:0 0 14px">${escapeHtml(title)}</h1>${bodyHtml}</div>
<p style="font-size:12px;color:#6b7280;margin-top:14px">Vignesh Hospital, No. 220/135, 2nd Agraharam, Car Street, Salem, Tamil Nadu 636001 · Hospital: +91 96263 61797 · Online consultation WhatsApp: ${help}<br>
Online payment on this site is only for the doctor consultation fee. Medicines are not sold or paid for on this website.</p>
</div></body></html>`;
}

const row = (label, value) => `<tr><td style="padding:6px 10px 6px 0;color:#6b7280;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td><td style="padding:6px 0;font-weight:bold">${value}</td></tr>`;
const button = (href, label) => `<p style="margin:18px 0"><a href="${escapeHtml(href)}" style="display:inline-block;background:#0B4F3A;color:#F3DF9B;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:10px">${escapeHtml(label)}</a></p>`;

// How long the links work, for the emails.
function linkRule(b, lang) {
  if (b.slot && b.slotLost) return lang === 'ta' ? 'புதிய நேரம் முடிவானதும் இந்த லிங்க் அந்த நேரத்தில் வேலை செய்யும்.' : 'The link will work at the new time once it is fixed.';
  if (b.slot) return lang === 'ta' ? `இந்த லிங்க் உங்கள் ஆலோசனை நேரத்தில் மட்டும் வேலை செய்யும் (${slots.EARLY_MINUTES} நிமிடம் முன்பே திறக்கும்).` : `The link works only at your appointment time (it opens ${slots.EARLY_MINUTES} minutes early).`;
  return lang === 'ta' ? `இந்த லிங்க் பணம் செலுத்திய நாளிலிருந்து ${LINK_DAYS} நாட்கள் வேலை செய்யும்.` : `The link works for ${LINK_DAYS} days after payment.`;
}
const LOST_TA = 'நீங்கள் தேர்ந்தெடுத்த நேரம் வேறொருவருக்குப் பதிவாகிவிட்டது. புதிய நேரத்தை நாங்கள் WhatsApp-ல் தெரிவிப்போம்.';
const LOST_EN = 'The time you chose was just taken by someone else. We will send you a new time on WhatsApp.';

function hospitalEmail(b) {
  const when = slots.slotText(b.slot, b.slotMin).en;
  const subject = `New online booking ${b.bookingId}: ${b.name} (₹${b.amount} paid)${when && !b.slotLost ? ' for ' + when : ''}`;
  const html = layout('New online consultation booking (paid)', `
<table style="border-collapse:collapse;font-size:14px">
${row('Booking ID', escapeHtml(b.bookingId))}
${when ? row('Appointment', b.slotLost ? `⚠️ ${escapeHtml(when)} was already taken. Please choose a new time for this patient in the admin panel.` : escapeHtml(when)) : ''}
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
<b>Video call:</b> open the doctor link at the consultation time (no sign-in needed). It is a private room: only ${escapeHtml(b.name)} (${escapeHtml(b.bookingId)}) with the patient link, and you with this link, can enter. ${b.slot ? 'The patient link works only at the appointment time; the doctor link also opens before and after it.' : `Links work for ${LINK_DAYS} days after payment.`} The doctor link is also in the admin panel.</div>
<p style="font-size:13px;word-break:break-all;color:#6b7280">Patient link (already shown to the patient${b.email ? ' and emailed' : ''}): ${escapeHtml(b.patientLink)}</p>`, b.help);
  const text = `New online booking ${b.bookingId}\n${when ? 'Appointment: ' + when + (b.slotLost ? ' (ALREADY TAKEN: please choose a new time in the admin panel)' : '') + '\n' : ''}Patient: ${b.name}\nPhone: +91 ${b.phone}\n${b.email ? 'Email: ' + b.email + '\n' : ''}${b.concern ? 'Concern: ' + b.concern + '\n' : ''}Payment: ₹${b.amount} paid (Cashfree order ${b.orderId})\n\nDoctor link: ${b.doctorLink}\nPatient link: ${b.patientLink}`;
  return { subject, html, text };
}

// The confirmation page shown after payment, for patients who never came back to it.
const bookingPage = (b) => new URL(b.patientLink).origin + '/?order_id=' + b.orderId + '#booking';

function patientEmail(b) {
  const ta = b.lang === 'ta';
  const when = slots.slotText(b.slot, b.slotMin)[ta ? 'ta' : 'en'];
  const lost = Boolean(when && b.slotLost);
  const subject = b.moved ? (ta ? `புதிய ஆலோசனை நேரம்: ${when} (${b.bookingId})` : `New consultation time: ${when} (${b.bookingId})`) : ta
    ? `முன்பதிவு உறுதி — விக்னேஷ் ஹாஸ்பிடல் ஆன்லைன் ஆலோசனை (${b.bookingId})`
    : `Booking confirmed: Vignesh Hospital online consultation (${b.bookingId})`;
  const html = layout(b.moved ? (ta ? 'உங்கள் ஆலோசனை நேரம் மாற்றப்பட்டது' : 'Your consultation time has changed') : ta ? 'உங்கள் ஆன்லைன் ஆலோசனை உறுதிசெய்யப்பட்டது' : 'Your online consultation is confirmed', `
<p style="font-size:15px">${ta ? 'வணக்கம்' : 'Hello'} ${escapeHtml(b.name)},</p>
<p style="font-size:14px">${ta
    ? `டாக்டர் R. ராகவேந்திர பாலாஜி அவர்களுடனான உங்கள் ஆன்லைன் வீடியோ ஆலோசனை உறுதிசெய்யப்பட்டது. ₹${b.amount} கட்டணம் பெறப்பட்டது.`
    : `Your online video consultation with ${DOCTOR_NAME} is confirmed. We have received your ₹${b.amount} payment.`}</p>
<table style="border-collapse:collapse;font-size:14px">
${row('Booking ID', escapeHtml(b.bookingId))}
${when && !lost ? row(ta ? 'ஆலோசனை நேரம்' : 'Appointment', escapeHtml(when)) : ''}
${row(ta ? 'கட்டணம்' : 'Fee', `₹${b.amount} ✅`)}
${row(ta ? 'பேமெண்ட் எண்' : 'Payment reference', escapeHtml(b.orderId))}
</table>
${lost ? `<p style="font-size:14px;background:#FEF3C7;border-radius:10px;padding:12px"><b>${ta ? LOST_TA : LOST_EN}</b></p>` : ''}
${button(b.patientLink, ta ? 'வீடியோ காலில் இணைய' : 'Join the video call')}
<p style="font-size:13px;word-break:break-all;color:#374151">${escapeHtml(b.patientLink)}</p>
<p style="margin:18px 0"><a href="${escapeHtml(bookingPage(b))}" style="display:inline-block;background:#ffffff;color:#0B4F3A;border:2px solid #0B4F3A;text-decoration:none;font-weight:bold;padding:10px 18px;border-radius:10px">${ta ? '🔔 என் பதிவுப் பக்கம் (WhatsApp, 5 நிமிட அறிவிப்பு)' : '🔔 My booking page (WhatsApp, 5-minute alert)'}</a></p>
<div style="font-size:13px;background:#FBF9F4;border:1px solid #e8dcb0;border-radius:10px;padding:12px;margin-top:12px">${ta
    ? `ஆலோசனை நேரத்தில் லிங்கை திறந்து, கேமரா மற்றும் மைக்கை அனுமதித்து “Join” அழுத்தவும். டாக்டர் உங்களுடன் இணைவார். App எதுவும் தேவையில்லை. ${linkRule(b, 'ta')} உதவிக்கு WhatsApp: ${b.help}`
    : `At your consultation time, open the link, allow camera and microphone, and tap “Join”. The doctor will join you. No app is needed. ${linkRule(b, 'en')} For help, WhatsApp ${b.help}.`}</div>
<p style="font-size:12px;color:#6b7280">${ta
    ? 'இந்த லிங்கை மற்றவர்களுடன் பகிர வேண்டாம். அவசர நிலைகளில் 108-ஐ அழைக்கவும்.'
    : 'Please do not share this link. For emergencies, call 108.'} <a href="https://vigneshhospitals.in/policy.html">${ta ? 'கொள்கைகள்' : 'Policies'}</a></p>`, b.help);
  const text = ta
    ? `வணக்கம் ${b.name},\nஉங்கள் ஆன்லைன் ஆலோசனை உறுதிசெய்யப்பட்டது. Booking ID: ${b.bookingId}\n${lost ? LOST_TA + '\n' : when ? 'ஆலோசனை நேரம்: ' + when + '\n' : ''}கட்டணம்: ₹${b.amount}\nவீடியோ கால் லிங்க்: ${b.patientLink}\nஎன் பதிவுப் பக்கம்: ${bookingPage(b)}\nஉதவிக்கு WhatsApp: ${b.help}`
    : `Hello ${b.name},\nYour online consultation is confirmed. Booking ID: ${b.bookingId}\n${lost ? LOST_EN + '\n' : when ? 'Appointment: ' + when + '\n' : ''}Fee: ₹${b.amount}\nVideo call link: ${b.patientLink}\nMy booking page: ${bookingPage(b)}\nHelp (WhatsApp): ${b.help}`;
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

// Tells the patient by email that the doctor changed the appointment time.
async function sendMovedEmail(b) {
  if (!validEmail(b.email)) return false;
  const settings = await store.getSettings();
  const m = patientEmail(Object.assign({ help: formatWhatsapp(settings.whatsapp), moved: true }, b));
  await sendEmail({ to: b.email, ...m, idempotencyKey: 'vic-moved-' + b.orderId + '-' + b.slot + '-' + Math.floor(Date.now() / 60000) });
  return true;
}

// Tells one side that the other has opened the video call: an email and a notification on the
// devices where notifications are on. At most one notification in 5 minutes and one email in
// 30, however often the link is opened. Never throws, and never holds the caller up for long.
async function tellOther(b, clicked) {
  const byPatient = clicked === 'p';
  const ta = b.lang === 'ta';
  const message = byPatient
    ? { title: '🔔 ' + b.name + ' is waiting in the video call', body: b.bookingId + ' · +91 ' + b.phone + '. Tap to join.', url: b.doctorLink, tag: b.orderId }
    : ta ? { title: '🔔 டாக்டர் வீடியோ காலில் வந்துவிட்டார்', body: 'இணைய இங்கே தட்டவும் (' + b.bookingId + ')', url: b.patientLink, tag: b.orderId }
      : { title: '🔔 The doctor has joined the video call', body: 'Tap here to join (' + b.bookingId + ')', url: b.patientLink, tag: b.orderId };
  const pushIt = async () => {
    if (!await store.firstTime('push:' + clicked + ':' + b.orderId, 300)) return;
    await Promise.all([
      push.sendToDevices(byPatient ? push.ADMIN_DEVICES : push.patientDevices(b.orderId), message),
      byPatient && telegram.sendToDoctor(message.title + '\n' + b.bookingId + ' · +91 ' + b.phone, { label: '🎥 Join the video call', url: b.doctorLink })
    ]);
  };
  const mailIt = async () => {
    const settings = await store.getSettings();
    const to = byPatient ? settings.hospitalEmail || (process.env.HOSPITAL_EMAIL || '').trim() : b.email;
    if (!validEmail(to) || !await store.firstTime('mail:' + clicked + ':' + b.orderId, 1800)) return;
    const label = byPatient ? 'Join the video call' : ta ? 'வீடியோ காலில் இணைய' : 'Join the video call';
    await sendEmail({
      to, subject: message.title + ' (' + b.bookingId + ')',
      html: layout(message.title, `<p style="font-size:14px">${escapeHtml(message.body)}</p>${button(message.url, label)}`, formatWhatsapp(settings.whatsapp)),
      text: message.title + '\n' + message.body + '\n' + message.url,
      idempotencyKey: 'vic-in-' + clicked + '-' + b.orderId + '-' + Math.floor(Date.now() / 1800000)
    });
  };
  const safely = (job) => job().catch((e) => console.error('Telling the other side failed', b.orderId, e.message));
  await Promise.race([Promise.all([safely(pushIt), safely(mailIt)]), new Promise((r) => setTimeout(r, 4000))]);
}

// The alert on the patient's own devices, when the video link opens. Never throws.
async function alertPatient(b) {
  const minutes = Math.max(1, Math.round((slots.startOf(b.slot) - Date.now()) / slots.MINUTE));
  const time = slots.timeText(b.slot);
  await push.sendToDevices(push.patientDevices(b.orderId), {
    ...(b.lang === 'ta'
      ? { title: `⏰ உங்கள் ஆலோசனை இன்னும் ${minutes} நிமிடத்தில்`, body: `நேரம்: ${time.ta}. இணைய இங்கே தட்டவும் (${b.bookingId}).` }
      : { title: `⏰ Your consultation is in ${minutes} minute${minutes === 1 ? '' : 's'}`, body: `Time: ${time.en}. Tap here to join (${b.bookingId}).` }),
    url: b.patientLink, tag: b.orderId + '-remind'
  }).catch((e) => console.error('Patient alert failed', b.orderId, e.message));
}

// Reminds both sides 10 minutes before: the doctor on every channel, the patient by email
// (their phone is alerted later, by alertPatient). Never throws.
async function sendReminder(b) {
  const settings = await store.getSettings();
  const ta = b.lang === 'ta';
  const minutes = Math.max(1, Math.round((slots.startOf(b.slot) - Date.now()) / slots.MINUTE));
  const time = slots.timeText(b.slot);
  const one = async (who, to, devices, message, label) => {
    const jobs = devices ? [push.sendToDevices(devices, { ...message, tag: b.orderId + '-remind' })] : [];
    if (validEmail(to)) jobs.push(sendEmail({
      to, subject: message.title + ' (' + b.bookingId + ')',
      html: layout(message.title, `<p style="font-size:14px">${escapeHtml(message.body)}</p>${button(message.url, label)}`, formatWhatsapp(settings.whatsapp)),
      text: message.title + '\n' + message.body + '\n' + message.url,
      idempotencyKey: 'vic-remind-' + who + '-' + b.orderId + '-' + b.slot
    }));
    for (const r of await Promise.allSettled(jobs)) if (r.status === 'rejected') console.error('Reminder failed', who, b.orderId, r.reason.message);
  };
  await Promise.all([
    telegram.sendToDoctor(`⏰ ${b.name}: video call in ${minutes} minutes\n${time.en} · ${b.bookingId} · +91 ${b.phone}`, { label: '🎥 Open the video call', url: b.doctorLink }),
    one('d', settings.hospitalEmail || (process.env.HOSPITAL_EMAIL || '').trim(), push.ADMIN_DEVICES, {
      title: `⏰ ${b.name}: video call in ${minutes} minutes`, body: `${time.en} · ${b.bookingId} · +91 ${b.phone}. Tap to open the call.`, url: b.doctorLink
    }, 'Open doctor video link'),
    one('p', b.email, null, ta ? {
      title: `⏰ உங்கள் ஆலோசனை இன்னும் ${minutes} நிமிடத்தில்`, body: `நேரம்: ${time.ta}. லிங்க் ${slots.EARLY_MINUTES} நிமிடம் முன்பே திறக்கும் (${b.bookingId}).`, url: b.patientLink
    } : {
      title: `⏰ Your consultation is in ${minutes} minutes`, body: `Time: ${time.en}. The link opens ${slots.EARLY_MINUTES} minutes before (${b.bookingId}).`, url: b.patientLink
    }, ta ? 'வீடியோ காலில் இணைய' : 'Join the video call')
  ]);
}

// New booking on the doctor's Telegram. The health concern is left out on purpose: it stays in the admin panel.
function tellNewBooking(b) {
  const when = slots.slotText(b.slot, b.slotMin).en;
  return telegram.sendToDoctor(`🆕 New booking: ${b.name} (₹${b.amount} paid)\n${when ? (b.slotLost ? '⚠️ ' + when + ' was already taken. Please choose a new time in the admin panel.' : '📅 ' + when) + '\n' : ''}${b.bookingId} · +91 ${b.phone}`,
    { label: '📋 Open the admin panel', url: 'https://vigneshhospitals.in/admin' });
}

// Everything that happens once a payment is confirmed (from the page check or the webhook):
// the appointment time is booked, the emails (sent once) and the booking record for the admin panel (saved once).
async function recordPaidBooking(order) {
  const booking = bookingFromOrder(order);
  if (!booking.concern && store.storeReady()) {
    booking.concern = await store.readConcern(booking.orderId)
      .catch((e) => { console.error('Reading concern failed', booking.orderId, e.message); return ''; });
  }
  const saved = store.storeReady()
    ? await store.lookUpBooking(booking.orderId).catch((e) => { console.error('Reading booking failed', booking.orderId, e.message); return {}; })
    : {};
  if (saved.booking) {
    // The time in the admin panel counts: the doctor may have changed it since the payment.
    Object.assign(booking, { slot: saved.booking.slot || '', slotMin: saved.booking.slotMin || 0, slotLost: Boolean(saved.booking.slotLost) });
  } else if (booking.slot && !saved.deleted) {
    booking.slotLost = slots.endOf(booking.slot, booking.slotMin) <= Date.now() ||
      !await slots.bookSlot(booking.slot, booking.slotMin, booking.orderId)
        .catch((e) => { console.error('Booking the time failed', booking.orderId, e.message); return true; }); // true = keep the time; others still see it reserved
  }
  // Resend remembers a sent email for a day; after that, reopening the page must not send it again.
  const old = saved.deleted || (saved.booking && Date.now() - Date.parse(saved.booking.paidAt) > 23 * 3600 * 1000);
  const [emailed] = await Promise.all([
    old ? { hospital: false, patient: false } : sendBookingEmails(booking),
    store.saveBooking(booking).then((isNew) => isNew && tellNewBooking(booking)).catch((e) => console.error('Saving booking failed', booking.orderId, e.message)),
    booking.slot && !booking.slotLost && !saved.deleted && planReminder(booking.slot).catch((e) => console.error('Planning the reminder failed', booking.orderId, e.message))
  ]);
  return { booking, emailed, deleted: Boolean(saved.deleted) };
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(data));
}

module.exports = {
  FEE, ORDER_RE, LINK_DAYS, joinKeyOk, dailyRoomName, DOCTOR_NAME, cashfree, cashfreeMode, newOrderId, bookingIdOf, isPaidConsultation, orderFee,
  videoLinks, sendMovedEmail, tellOther, sendReminder, alertPatient, bookingFromOrder, sendBookingEmails, recordPaidBooking, sendJson, validEmail, hospitalEmail, patientEmail, env
};

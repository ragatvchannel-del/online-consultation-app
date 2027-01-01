// Wakes this site at an exact minute, with Vercel Queues (included in the free plan). A wake-up
// carries no information: api/remind.js looks in the database for what is due, so a changed or
// deleted booking never gets a wrong reminder. The requests are the ones Vercel's own
// @vercel/queue package makes. A message goes to the version of the site that sent it, also
// after a newer one is live; the daily check (api/remind-plan.js) plans again with the newest.

const slots = require('./_slots');

const TOPIC = 'vic-reminders';
const REMIND_MINUTES = 10;            // the doctor's reminder and the patient's email go out this long before
const PATIENT_MINUTES = 5;            // the alert on the patient's phone: when the video link opens
const MAX_DELAY = 6.5 * 86400;        // Vercel keeps a message for 7 days at most

// Vercel gives every running function a short-lived token of its own.
function token() {
  const context = globalThis[Symbol.for('@vercel/request-context')];
  const headers = (context && context.get && (context.get() || {}).headers) || {};
  return headers['x-vercel-oidc-token'] || process.env.VERCEL_OIDC_TOKEN || '';
}

async function call(region, path, method, headers, body) {
  const auth = token();
  if (!auth) throw new Error('no Vercel token (OIDC) for the queue');
  const response = await fetch('https://' + region + '.vercel-queue.com/api/v3/topic/' + path, {
    method, body,
    headers: { authorization: 'Bearer ' + auth, 'vqs-deployment-id': process.env.VERCEL_DEPLOYMENT_ID || '', ...headers },
    signal: AbortSignal.timeout(4000)
  });
  if (!response.ok && response.status !== 409) throw new Error('Queue ' + response.status + ': ' + (await response.text()).slice(0, 200));
  return response.status;
}

// Asks for a wake-up in so many seconds. The same key is delivered only once.
const wakeIn = (seconds, key) => call(process.env.VERCEL_REGION || 'iad1', TOPIC, 'POST', {
  'content-type': 'application/json',
  'vqs-delay-seconds': String(seconds),
  'vqs-retention-seconds': String(seconds + 1800),
  'vqs-idempotency-key': key
}, '{}');

// Plans both reminders for a booked time. Later than MAX_DELAY: the daily check plans them.
async function planReminder(slot) {
  const left = Math.ceil((slots.startOf(slot) - Date.now()) / 1000);
  const plan = (minutes, key) => {
    const seconds = left - minutes * 60;
    return seconds >= 0 && seconds <= MAX_DELAY && wakeIn(seconds, key + slot);
  };
  await Promise.all([plan(REMIND_MINUTES, 'slot-'), plan(PATIENT_MINUTES, 'slot5-')]);
}

// Tells the queue that a delivered message is done, so it is not delivered again.
function done(headers) {
  const h = (name) => String(headers['ce-vqs' + name] || '');
  if (!h('receipthandle')) return 0;
  const region = /^[a-z]{2,5}\d{1,2}$/.test(h('region')) ? h('region') : process.env.VERCEL_REGION || 'iad1';
  return call(region, [h('queuename'), 'consumer', h('consumergroup'), 'lease', h('receipthandle')].map(encodeURIComponent).join('/'), 'DELETE', {});
}

module.exports = { REMIND_MINUTES, PATIENT_MINUTES, wakeIn, planReminder, done };

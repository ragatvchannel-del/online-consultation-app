// /api/push — notifications for a patient's own device.
//   GET                      the public key a browser needs to switch notifications on
//   POST {o, w, k, sub}      remembers this device for one booking; o, w and k come from the
//                            booking's own video link, so nobody else can add a device
// The doctor's devices are added through the admin panel (api/admin.js).

const { ORDER_RE, joinKeyOk, sendJson } = require('./_lib');
const push = require('./_push');

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') return sendJson(res, 200, { key: await push.publicKey() });
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
    const { o, w, k, sub } = req.body && typeof req.body === 'object' ? req.body : {};
    if (!ORDER_RE.test(String(o)) || !['p', 'c'].includes(w) || !joinKeyOk(String(o), w, k)) return sendJson(res, 403, { error: 'link' });
    const list = push.patientDevices(String(o));
    if (!await push.saveDevice(list, sub, 60)) return sendJson(res, 400, { error: 'subscription' });
    return sendJson(res, 200, { ok: true });
  } catch (error) {
    console.error('Push setup failed:', error.message);
    return sendJson(res, 503, { error: 'store' });
  }
};

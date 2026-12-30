// GET /api/page?p=index|policy — serves the home page and the policy page with the settings
// from the admin panel filled in: the fee, the WhatsApp number, the announcement banner and
// "bookings paused". vercel.json sends "/", "/index.html" and "/policy.html" here.
// The page templates live in /site and are written with the original values (₹199,
// 98512 34547); this only swaps in different values when the admin has changed them.

const fs = require('node:fs');
const path = require('node:path');
const { getSettings, DEFAULT_SETTINGS } = require('./_store');
const { isTheme, isFont, applyLook } = require('./_themes');

const PAGES = { index: 'index.html', policy: 'policy.html' };
const templates = {};

function template(name) {
  if (!templates[name]) templates[name] = fs.readFileSync(path.join(__dirname, '..', 'site', PAGES[name]), 'utf8');
  return templates[name];
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function render(name, s) {
  let html = template(name);

  if (s.fee !== DEFAULT_SETTINGS.fee) {
    const fee = String(s.fee);
    html = html.replace(/₹(\s?)199(?!\d)/g, (m, space) => '₹' + space + fee)
      .replace(/"price": "199"/g, '"price": "' + fee + '"');
  }

  if (s.whatsapp !== DEFAULT_SETTINGS.whatsapp) {
    const d = s.whatsapp;
    html = html.split('98512 34547').join(d.slice(0, 5) + ' ' + d.slice(5))
      .split('98512-34547').join(d.slice(0, 5) + '-' + d.slice(5))
      .split('9851234547').join(d);
  }

  if (s.bannerOn && (s.bannerTa || s.bannerEn)) {
    const ta = escapeHtml(s.bannerTa || s.bannerEn);
    const en = escapeHtml(s.bannerEn || s.bannerTa);
    const style = 'background:#F3DF9B;color:#062E22;font-weight:700;font-size:14px;line-height:1.4;text-align:center;padding:10px 16px';
    // The dot is outside the text, because the language button replaces the text
    const dot = '<style>@keyframes vicBlink{50%{opacity:.15}}.vic-dot{display:inline-block;width:14px;height:14px;border-radius:50%;background:#DC2626;margin-right:10px;vertical-align:-2px;animation:vicBlink 1.2s ease-in-out infinite}@media (prefers-reduced-motion:reduce){.vic-dot{animation:none}}</style><span class="vic-dot" aria-hidden="true"></span>';
    const banner = name === 'index'
      ? `<div role="status" style="${style}">${dot}<span data-ta="${ta}" data-en="${en}">${ta}</span></div>`
      : `<div role="status" style="${style}">${dot}<span class="lang-ta">${ta}</span><span class="lang-en">${en}</span></div>`;
    html = html.replace(/<body([^>]*)>/, (m) => m + '\n  ' + banner);
  }

  if (name === 'index' && !s.bookingsOpen) {
    const ta = escapeHtml(s.closedMessageTa || DEFAULT_SETTINGS.closedMessageTa);
    const en = escapeHtml(s.closedMessageEn || DEFAULT_SETTINGS.closedMessageEn);
    const wa = 'https://wa.me/91' + s.whatsapp;
    const notice = `<div id="bookingsPaused" class="text-center space-y-4 py-6">
            <div class="text-4xl">⏸️</div>
            <p class="text-base sm:text-lg font-extrabold text-emeraldDeep" data-ta="${ta}" data-en="${en}">${ta}</p>
            <a href="${wa}" target="_blank" rel="noopener" class="inline-flex items-center justify-center gap-2 py-3 px-6 rounded-xl bg-green-600 hover:bg-green-700 text-white font-bold text-sm shadow">💬 WhatsApp +91 ${s.whatsapp.slice(0, 5)} ${s.whatsapp.slice(5)}</a>
          </div>
          `;
    html = html.replace('<form id="step1Form" class="space-y-4">', notice + '<form id="step1Form" class="hidden space-y-4">');
  }

  return applyLook(html, s.theme, s.font);
}

module.exports = async function handler(req, res) {
  const name = String((req.query && req.query.p) || 'index');
  if (!PAGES[name]) { res.statusCode = 404; return res.end('Not found'); }
  const settings = { ...await getSettings() };
  // The admin panel's Preview button: /?theme=…&font=… shows a look without saving it
  if (isTheme(req.query.theme)) settings.theme = req.query.theme;
  if (isFont(req.query.font)) settings.font = req.query.font;
  let html;
  try {
    html = render(name, settings);
  } catch (error) {
    console.error('Page render failed, serving the plain page:', error.message);
    html = template(name);
  }
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  // Vercel's CDN keeps a copy for 30 seconds, so admin changes show within about a minute.
  res.setHeader('cache-control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=60');
  res.end(html);
};

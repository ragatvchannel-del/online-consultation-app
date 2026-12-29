// Website themes and fonts that can be picked in the admin panel.
// The page templates are written in the original green theme and font; applyLook() swaps the
// colours and font names. Gold stays the same in every theme.

// id, name, dark, main, light (the three colours of the header / button gradient)
const COLOR_THEMES = [
  ['emerald', 'Emerald (original)', '#062E22', '#0B4F3A', '#106047'],
  ['forest', 'Forest Green', '#12300F', '#1F4D1B', '#2A6124'],
  ['olive', 'Olive', '#2A2E0C', '#454B16', '#565D1E'],
  ['teal', 'Teal', '#042F2E', '#0B4F4C', '#0F615D'],
  ['peacock', 'Peacock', '#03303C', '#07505F', '#0B6274'],
  ['ocean', 'Ocean Blue', '#06283D', '#0B4666', '#105A80'],
  ['navy', 'Navy', '#0A1F44', '#14346B', '#1B4484'],
  ['sapphire', 'Sapphire', '#0B2559', '#123C8C', '#184CA8'],
  ['royal', 'Royal Blue', '#14205C', '#22358F', '#2C43AA'],
  ['midnight', 'Midnight', '#0B1026', '#1B2447', '#27335F'],
  ['indigo', 'Indigo', '#1E1B4B', '#312E81', '#3F3BA0'],
  ['violet', 'Violet', '#2A1248', '#46207A', '#572B94'],
  ['plum', 'Plum', '#35103A', '#571C5F', '#6B2674'],
  ['magenta', 'Magenta', '#460A34', '#701353', '#861C65'],
  ['wine', 'Wine', '#2D0A1E', '#521436', '#661C46'],
  ['rose', 'Deep Rose', '#4A0A22', '#7A1438', '#911C46'],
  ['ruby', 'Ruby', '#4A0610', '#7D0E1E', '#941828'],
  ['maroon', 'Maroon', '#3B0A0A', '#641414', '#7A1C1C'],
  ['brick', 'Brick', '#3F140A', '#6B2412', '#80301A'],
  ['copper', 'Copper', '#3B1C0A', '#623212', '#754019'],
  ['bronze', 'Bronze', '#2F2408', '#50400F', '#614E17'],
  ['coffee', 'Coffee', '#2B1A12', '#4A2E20', '#5C3B2B'],
  ['slate', 'Slate', '#17212B', '#2C3B4A', '#3A4B5D'],
  ['charcoal', 'Charcoal', '#161616', '#2E2E2E', '#3D3D3D']
];

// Medical themes: the same, plus a gold line-drawing repeated in the background (24×24 paths)
const DOCTOR_THEMES = [
  ['stethoscope', 'Stethoscope', '#05303A', '#0A4F5E', '#0E6072', 'M5 3v5a4 4 0 0 0 8 0V3M4 3h2M12 3h2M9 12v3a5 5 0 0 0 10 0v-2M19 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4'],
  ['heartbeat', 'Heartbeat', '#40101C', '#6E1A30', '#84233C', 'M1 12h5l2-5 4 11 3-8 1.5 2H23'],
  ['cross', 'Medical Cross', '#06322B', '#0A5548', '#0F6859', 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z'],
  ['capsule', 'Capsule', '#10265A', '#1C3F8F', '#264EA8', 'M4 13l9-9a5 5 0 0 1 7 7l-9 9a5 5 0 0 1-7-7zM8.5 8.500l7 7'],
  ['herbal', 'Herbal Leaf', '#17330F', '#2A551C', '#356826', 'M4 20C4 10 10 4 20 4c0 10-6 16-16 16zM4 20L14 10M9 15v-5M9 15h5'],
  ['mortar', 'Siddha Mortar', '#33260B', '#574312', '#69521A', 'M3 10h18M5 10c0 6 3 8 7 8s7-2 7-8M8 21h8M12 18v3M13 10l5-7'],
  ['dna', 'DNA', '#221A52', '#3A2D86', '#483A9E', 'M7 2c0 7 10 6 10 12 0 4-3 6-3 8M17 2c0 7-10 6-10 12 0 4 3 6 3 8M8 5h8M8 17h8M10 9h4'],
  ['heart', 'Heart Care', '#45102B', '#741C49', '#8A2658', 'M12 20C5 15 3 12 3 8.500A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 9 1.500c0 3.5-2 6.5-9 11.500zM12 10v5M9.5 12.500h5'],
  ['drop', 'Healing Drop', '#062A4A', '#0C4878', '#115A92', 'M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11zM9 14a3 3 0 0 0 3 3'],
  ['molecule', 'Molecule', '#0B3340', '#125468', '#18667E', 'M12 3l5 3v6l-5 3-5-3V6zM12 15v5M17 12l4 2M7 12l-4 2M12 6l2.5 1.500v3'],
  ['hospital', 'Hospital', '#1A2740', '#2E4369', '#3B5480', 'M4 21V8h16v13M2 21h20M8 8V4h8v4M12 10v5M9.5 12.500h5M10 21v-4h4v4'],
  ['lotus', 'Lotus Wellness', '#3A1446', '#60246F', '#743085', 'M12 19c-4-3-4-9 0-14 4 5 4 11 0 14zM12 19c-5 1-9-2-10-8 4 0 7 2 8 5M12 19c5 1 9-2 10-8-4 0-7 2-8 5']
];

const THEMES = [
  ...COLOR_THEMES.map(([id, name, deep, brand, light]) => ({ id, name, group: 'color', deep, brand, light })),
  ...DOCTOR_THEMES.map(([id, name, deep, brand, light, icon]) => ({ id, name, group: 'doctor', deep, brand, light, icon }))
];

// id, name, Google Fonts families (first one is used first). Every choice covers Tamil and English.
const W = ':wght@400;500;600;700;800';
const NOTO = ['Noto Sans Tamil', W];
const FONTS = [
  ['default', 'Jakarta + Noto Tamil (original)', ['Plus Jakarta Sans', W], NOTO],
  ['poppins', 'Poppins + Noto Tamil', ['Poppins', W], NOTO],
  ['inter', 'Inter + Noto Tamil', ['Inter', W], NOTO],
  ['nunito', 'Nunito + Noto Tamil', ['Nunito', W], NOTO],
  ['lora', 'Lora + Noto Serif Tamil', ['Lora', ':wght@400;500;600;700'], ['Noto Serif Tamil', W]],
  ['notoserif', 'Noto Serif Tamil', ['Noto Serif Tamil', W]],
  ['mukta', 'Mukta Malar', ['Mukta Malar', W]],
  ['hind', 'Hind Madurai', ['Hind Madurai', ':wght@400;500;600;700']],
  ['catamaran', 'Catamaran', ['Catamaran', W]],
  ['anek', 'Anek Tamil', ['Anek Tamil', W]],
  ['baloo', 'Baloo Thambi', ['Baloo Thambi 2', W]],
  ['arima', 'Arima', ['Arima', ':wght@400;500;600;700']],
  ['meera', 'Meera Inimai', ['Meera Inimai', '']],
  ['pavanam', 'Pavanam', ['Pavanam', '']],
  ['tiro', 'Tiro Tamil', ['Tiro Tamil', '']],
  ['kavivanar', 'Kavivanar (handwriting)', ['Kavivanar', '']]
].map(([id, name, ...families]) => ({ id, name, families: families.map((f) => f[0]), query: families.map((f) => 'family=' + f[0].replace(/ /g, '+') + f[1]).join('&') }));

const isTheme = (id) => THEMES.some((t) => t.id === id);
const isFont = (id) => FONTS.some((f) => f.id === id);

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const tint = (hex, part) => '#' + rgb(hex).map((v) => Math.round(255 - (255 - v) * part).toString(16).padStart(2, '0')).join('');

function patternUrl(icon) {
  const draw = (x, y, turn) => `<path transform="translate(${x} ${y}) rotate(${turn} 12 12) scale(1.5)" d="${icon}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><g fill="none" stroke="#D4AF37" stroke-opacity=".2" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${draw(18, 18, -12)}${draw(93, 93, 12)}</g></svg>`;
  return "url('data:image/svg+xml," + encodeURIComponent(svg).replace(/\(/g, '%28').replace(/\)/g, '%29') + "')";
}

function applyTheme(html, t) {
  const swap = { '#062E22': t.deep, '#0B4F3A': t.brand, '#106047': t.light, '#137255': t.light };
  html = html.replace(/#(?:062E22|0B4F3A|106047|137255)\b/g, (hex) => swap[hex])
    .replace('rgba(3, 24, 18, .72)', 'rgba(' + rgb(t.deep).map((v) => Math.round(v / 2)).join(', ') + ', .72)')
    // the light green text on dark areas becomes a light tint of the theme colour
    .replace(/colors: \{/, `colors: {\n            emerald: { 50: '${tint(t.brand, 0.06)}', 100: '${tint(t.brand, 0.14)}', 200: '${tint(t.brand, 0.26)}', 700: '${t.brand}' },`);
  if (t.icon) {
    const url = patternUrl(t.icon);
    html = html.replace(/opacity-10 pointer-events-none" style="[^"]*"/, () => `pointer-events-none" style="background-image: ${url};"`)
      .replace('</style>', () => `  footer.emerald-gradient { background-image: ${url}, linear-gradient(145deg, ${t.deep} 0%, ${t.brand} 60%, ${t.light} 100%); }\n    #pricing { background-image: ${url}; }\n  </style>`);
  }
  return html;
}

function applyFont(html, f) {
  const css = f.families.map((n) => `'${n}'`).join(', ');
  const js = f.families.map((n) => `'"${n}"'`).join(', ');
  return html
    .replace(/https:\/\/fonts\.googleapis\.com\/css2\?[^"]*/, 'https://fonts.googleapis.com/css2?' + f.query + '&display=swap')
    .replace("'Plus Jakarta Sans', 'Noto Sans Tamil', ui-sans-serif", css + ", 'Noto Sans Tamil', ui-sans-serif")
    .replace(`'"Plus Jakarta Sans"', '"Noto Sans Tamil"', 'ui-sans-serif'`, js + ", 'ui-sans-serif'")
    .replace(`'"Noto Sans Tamil"', '"Plus Jakarta Sans"', 'sans-serif'`, js + ", 'sans-serif'");
}

function applyLook(html, themeId, fontId) {
  const theme = THEMES.find((t) => t.id === themeId);
  const font = FONTS.find((f) => f.id === fontId);
  if (theme && theme.id !== 'emerald') html = applyTheme(html, theme);
  if (font && font.id !== 'default') html = applyFont(html, font);
  return html;
}

module.exports = { THEMES, FONTS, isTheme, isFont, applyLook };

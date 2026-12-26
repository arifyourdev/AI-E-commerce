/** Soft, tonal backgrounds: [light, dark] pairs for a diagonal gradient. Chosen per product name, so it is stable. */
const PALETTE: Array<[string, string]> = [
  ["#efe6da", "#d9c7b0"], // sand
  ["#e3e8e2", "#b9c6b8"], // sage
  ["#e7e2ec", "#c4b9d1"], // lilac
  ["#f1e4dc", "#d8b9a6"], // clay
  ["#e2e7ec", "#b6c3cf"], // mist
  ["#efe9d8", "#d4c79e"], // wheat
];

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

/** "classic-tee.jpg" → "Classic Tee". Anything unusual becomes "Product". */
export function labelFromFile(file: string): string {
  const base = file.replace(/\.[a-z0-9]+$/i, "");
  if (!/^[a-z0-9-]{1,80}$/i.test(base)) return "Product";
  return base
    .split("-")
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * A 4:5 "studio shot" stand-in: tonal gradient, a soft plinth and halo, the
 * product initial in a large serif and the name in small caps. Development only.
 */
export function placeholderSvg(file: string): string {
  const label = labelFromFile(file);
  let hash = 0;
  for (const ch of label) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const [light, dark] = PALETTE[hash % PALETTE.length]!;
  const initial = escapeXml(label[0] ?? "P");
  const name = escapeXml(label.toUpperCase());
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000" viewBox="0 0 800 1000" role="img" aria-label="${escapeXml(label)}">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
<radialGradient id="h" cx="0.5" cy="0.42" r="0.45"><stop offset="0" stop-color="#ffffff" stop-opacity="0.55"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
</defs>
<rect width="800" height="1000" fill="url(#g)"/>
<rect width="800" height="1000" fill="url(#h)"/>
<ellipse cx="400" cy="745" rx="210" ry="26" fill="#000" opacity="0.07"/>
<text x="400" y="560" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-weight="600" font-size="300" fill="#ffffff" fill-opacity="0.75">${initial}</text>
<text x="400" y="860" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="26" letter-spacing="8" fill="#2b2824" fill-opacity="0.7">${name}</text>
</svg>`;
}

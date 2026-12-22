// Kleine DOM- und Formatierungshelfer.

/** h('div', {class: 'x', onclick: fn}, 'Text', kind, …) – Texte werden nie als HTML interpretiert. */
export function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (k === 'style') node.style.cssText = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : String(c));
  }
  return node;
}

const nf0 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const fmtInt = (n) => nf0.format(n);
export const fmt1 = (n) => nf1.format(n);

/** Rundet Entfernungen so, dass sie nicht genauer wirken, als sie sind. */
export function fmtKm(km) {
  if (km < 100) return `${nf0.format(Math.round(km))}\u00a0km`;
  if (km < 1000) return `${nf0.format(Math.round(km / 10) * 10)}\u00a0km`;
  return `${nf0.format(Math.round(km / 100) * 100)}\u00a0km`;
}

export function fmtPop(n) {
  if (n >= 1e9) return `${nf2.format(n / 1e9)}\u00a0Mrd.`;
  if (n >= 1e6) return `${nf1.format(n / 1e6)}\u00a0Mio.`;
  if (n >= 1e4) return `${nf0.format(Math.round(n / 1e3))}\u00a0Tsd.`;
  return nf0.format(n);
}

export const fmtLat = (lat) => `${nf2.format(Math.abs(lat))}° ${lat >= 0 ? 'N' : 'S'}`;
export const fmtLon = (lon) => `${nf2.format(Math.abs(lon))}° ${lon >= 0 ? 'O' : 'W'}`;

export function fmtDauer(stunden) {
  const min = Math.round(stunden * 60);
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}

/** Vergleichsform für die Suche: klein, ohne Akzente, ß → ss. */
export function norm(s) {
  return s.toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Erster Fakt groß als Karte, alle weiteren als knappe Stichpunkte zum Aufklappen.
 * `zustand.offen` merkt sich über Neuaufbauten hinweg, ob die Liste aufgeklappt ist.
 */
export function faktenBlock(fakten, zustand, titel = 'Mehr dazu') {
  if (!fakten.length) return null;
  const [[kopf, text], ...rest] = fakten;
  const karte = h('article', { class: 'fakt-haupt' }, h('div', { class: 'eyebrow' }, kopf), h('p', {}, text));
  if (!rest.length) return h('div', { class: 'fakten' }, karte);
  const details = h('details', { class: 'mehr', open: zustand.offen },
    h('summary', {}, `${titel} (${rest.length})`),
    h('ul', { class: 'punkte' }, rest.map(([, t]) => h('li', {}, t))));
  details.addEventListener('toggle', () => { zustand.offen = details.open; });
  return h('div', { class: 'fakten' }, karte, details);
}

// ---------- Handy-Ansicht: Karte vollflächig, Bedienung schwebt darüber ----------

const schmal = matchMedia('(max-width: 820px)');

/**
 * So viele Pixel vom oberen und unteren Kartenrand halten Inhalte Abstand, damit nichts unter
 * den Knöpfen oder der Info-Pille liegt. Auf beiden Seiten gleich viel, die Kartenmitte bleibt
 * also die Mitte. Am Computer ist die Karte ganz frei.
 */
export function kartenRand(mapEl) {
  if (!schmal.matches) return 0;
  const knoepfe = document.getElementById('karten-aktionen').getBoundingClientRect();
  // offsetTop zählt ab dem Seitenanfang und hängt deshalb nicht vom Scrollstand ab
  const unten = mapEl.clientHeight - document.getElementById('info-pille').offsetTop;
  return Math.round(Math.max(knoepfe.bottom + 4, unten + 4));
}

/** Breite und Höhe des sichtbaren Kartenausschnitts. */
export function freieFlaeche(mapEl) {
  return { breite: mapEl.clientWidth || 800, hoehe: Math.max(120, (mapEl.clientHeight || 600) - 2 * kartenRand(mapEl)) };
}

/** Bringt auf dem Handy die Karte wieder ins Blickfeld, wenn das Bedienfeld darüber geschoben ist. */
export function zeigeKarte() {
  if (!schmal.matches || !window.scrollY) return;
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/** Meldet, wenn sich die Fläche ändert (Handy gedreht, Fenster schmaler gezogen). Liefert eine Abmeldefunktion. */
export function beiLayoutwechsel(fn) {
  schmal.addEventListener('change', fn);
  return () => schmal.removeEventListener('change', fn);
}

/** Linien-Symbol aus einem SVG-Pfad (24 × 24). */
export function symbol(pfad, groesse = 20) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const p = document.createElementNS(ns, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: groesse, height: groesse, 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const [k, v] of Object.entries({ d: pfad, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) p.setAttribute(k, v);
  svg.append(p);
  return svg;
}

let toastTimer;
export function toast(text) {
  const node = document.getElementById('toast');
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 2200);
}

export async function copyLink() {
  try {
    await navigator.clipboard.writeText(location.href);
    toast('Link kopiert');
  } catch {
    toast('Kopieren nicht möglich – bitte die Adresszeile nutzen');
  }
}

const cache = new Map();
/** Lädt eine JSON-Datei einmal pro Sitzung. */
export function loadJSON(url) {
  if (!cache.has(url)) {
    cache.set(
      url,
      fetch(url).then((r) => {
        if (!r.ok) throw new Error(`${url}: ${r.status}`);
        return r.json();
      }),
    );
  }
  return cache.get(url);
}

/** Aktuelle Kartenfarben aus den CSS-Variablen lesen. */
export function mapColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name) => cs.getPropertyValue(name).trim();
  return {
    ocean: v('--map-ocean'),
    land: v('--map-land'),
    border: v('--map-border'),
    breite: v('--c-breite'),
    laenge: v('--c-laenge'),
    ink: v('--ink'),
    ink2: v('--ink-2'),
    surface: v('--surface'),
    akzent: v('--accent'),
    drei: v('--c-drei'),
    fluss: v('--c-fluss'),
    gleis: v('--c-gleis'),
    schleier: v('--map-schleier'),
  };
}

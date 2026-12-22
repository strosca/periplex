// Einstieg: Routing über den URL-Hash (#/ansicht?parameter), Farbschema, Quellen-Dialog.
import { h, copyLink, symbol } from './ui.js';
import { mountLinie } from './views/linie.js';
import { mountUmkreis } from './views/umkreis.js';
import { mountOrtsnamen } from './views/ortsnamen.js';

const ROUTES = {
  linie: mountLinie,
  umkreis: mountUmkreis,
  ortsnamen: mountOrtsnamen,
};
const DEFAULT_ROUTE = 'umkreis';

const panel = document.getElementById('panel');
const mapEl = document.getElementById('map');
const aktionenEl = document.getElementById('karten-aktionen');
const pille = document.getElementById('info-pille');
let current = null;

const SYMBOL_LINK = 'M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1';

/**
 * Schwebende Info-Pille der Handy-Ansicht: die wichtigste Zahl, immer im Blick.
 * Beim Hochschieben des Bedienfelds bleibt sie am oberen Rand stehen, ein Tipp öffnet die Details.
 */
const info = {
  wert: h('strong', { class: 'info-wert' }),
  einheit: h('span', { class: 'info-einheit' }),
  text: h('span', { class: 'info-text' }),
  zeige({ wert, einheit = '', text = '', farbe = '' }) {
    if (wert != null) info.wert.textContent = wert;
    info.einheit.textContent = einheit;
    info.text.textContent = text;
    pille.style.setProperty('--punkt', farbe || 'var(--c-breite)');
  },
  /** Nur die Zahl, z. B. während sie hochzählt. */
  setzeWert(wert) { info.wert.textContent = wert; },
  /** Pulsiert, solange auf den Server gewartet wird. */
  laedt(an) { pille.classList.toggle('laedt', an); },
};
pille.append(
  h('span', { class: 'info-punkt' }),
  h('span', { class: 'info-zeilen' }, h('span', { class: 'info-kopf' }, info.wert, info.einheit), info.text),
  symbol('M7 14.500l5-5 5 5', 18),
);
pille.addEventListener('click', () => {
  const offen = document.body.classList.contains('offen');
  const ruhig = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ziel = panel.querySelector('[data-details]') ?? panel;
  const rand = parseFloat(getComputedStyle(pille).top) + pille.offsetHeight + 16; // Unterkante der angehefteten Pille
  const oben = ziel.getBoundingClientRect().top + window.scrollY - rand;
  window.scrollTo({ top: offen ? 0 : oben, behavior: ruhig ? 'auto' : 'smooth' });
});
window.addEventListener('scroll', () => document.body.classList.toggle('offen', window.scrollY > 60), { passive: true });

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  return { path: ROUTES[path] ? path : DEFAULT_ROUTE, params: new URLSearchParams(query) };
}

function render() {
  const { path, params } = parseHash();
  current?.view.destroy();
  mapEl.replaceChildren();
  mapEl.className = 'map';
  panel.replaceChildren();
  panel.scrollTop = 0;
  window.scrollTo(0, 0);
  info.laedt(false);
  info.zeige({ wert: '…', text: '\u00a0' }); // hält den Platz frei, bis das Ergebnis da ist
  document.body.dataset.route = path;
  for (const a of document.querySelectorAll('.nav a')) {
    a.toggleAttribute('aria-current', a.dataset.route === path);
  }
  const setParams = (obj) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(obj)) if (v != null && v !== '') q.set(k, v);
    history.replaceState(null, '', `#/${path}?${q}`);
  };
  // Knöpfe oben rechts auf der Karte: „Link“ gibt es immer, Ansichten können weitere ergänzen
  const setAktionen = (extra = []) => {
    const alle = [...extra, { text: 'Link', titel: 'Link zu dieser Ansicht kopieren', symbol: SYMBOL_LINK, onclick: copyLink }];
    aktionenEl.replaceChildren(...alle.map((a) => h('button', { type: 'button', class: 'karten-knopf', title: a.titel, 'aria-label': `${a.text}: ${a.titel}`, onclick: a.onclick },
      symbol(a.symbol), h('span', {}, a.text))));
  };
  setAktionen();
  current = { path, view: ROUTES[path]({ panel, mapEl, params, setParams, setAktionen, info }) };
}

window.addEventListener('hashchange', render);

// Farbschema
document.getElementById('btn-theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* privater Modus */ }
  current?.view.onTheme?.();
});

// Quellen
const dialog = document.getElementById('quellen');
document.getElementById('btn-quellen').addEventListener('click', () => dialog.showModal());
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

render();

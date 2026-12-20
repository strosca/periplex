// Einstieg: Routing über den URL-Hash (#/ansicht?parameter), Farbschema, Quellen-Dialog.
import { h, copyLink } from './ui.js';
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
let current = null;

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
    const alle = [...extra, { text: 'Link', titel: 'Link zu dieser Ansicht kopieren', onclick: copyLink }];
    aktionenEl.replaceChildren(...alle.map((a) => h('button', { type: 'button', class: 'karten-knopf', title: a.titel, onclick: a.onclick }, a.text)));
  };
  setAktionen();
  current = { path, view: ROUTES[path]({ panel, mapEl, params, setParams, setAktionen }) };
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

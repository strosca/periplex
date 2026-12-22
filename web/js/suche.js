// Suchfeld mit Vorschlagsliste (Tastatur und Maus/Touch).
import { h } from './ui.js';

let zaehler = 0;

/**
 * @param {object} o
 * @param {string} o.placeholder
 * @param {(q: string) => Array<{name: string, zusatz?: string}>} o.finde  liefert Treffer zur Eingabe
 * @param {(treffer: object) => void} o.onWahl
 */
export function erstelleSuche({ placeholder, finde, onWahl }) {
  const id = `treffer-${++zaehler}`;
  const input = h('input', {
    type: 'search', class: 'search-input', placeholder, autocomplete: 'off', spellcheck: 'false',
    'aria-label': 'Ort suchen', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': id,
  });
  const liste = h('ul', { class: 'treffer', id, role: 'listbox', hidden: true });
  let treffer = [];
  let aktiv = -1;

  function zeige() {
    liste.hidden = !treffer.length;
    input.setAttribute('aria-expanded', String(!!treffer.length));
    liste.replaceChildren(...treffer.map((t, i) => h('li', {
      role: 'option', 'aria-selected': String(i === aktiv), class: i === aktiv ? 'aktiv' : '',
      onmousedown: (e) => { e.preventDefault(); waehle(t); },
    }, h('span', {}, t.name), t.zusatz ? h('span', { class: 'muted' }, t.zusatz) : null)));
  }

  function waehle(t) {
    input.value = '';
    treffer = [];
    zeige();
    input.blur();
    onWahl(t);
  }

  input.addEventListener('input', () => {
    const q = input.value.trim();
    treffer = q.length >= 2 ? finde(q) : [];
    aktiv = treffer.length ? 0 : -1;
    zeige();
  });
  input.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && treffer.length) {
      e.preventDefault();
      aktiv = (aktiv + (e.key === 'ArrowDown' ? 1 : treffer.length - 1)) % treffer.length;
      zeige();
    } else if (e.key === 'Enter' && treffer[aktiv]) {
      e.preventDefault();
      waehle(treffer[aktiv]);
    } else if (e.key === 'Escape') {
      treffer = [];
      zeige();
    }
  });
  // Auf dem Handy nach oben holen, damit die Treffer nicht hinter der Tastatur liegen
  input.addEventListener('focus', () => {
    if (matchMedia('(max-width: 820px)').matches) setTimeout(() => input.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
  });
  input.addEventListener('blur', () => setTimeout(() => { treffer = []; zeige(); }, 150));

  return h('div', { class: 'search-field' }, input, liste);
}

/** Treffer aus einer Liste mit vorbereitetem Suchschlüssel `key`: Wortanfang vor Wortmitte. */
export function filtere(liste, q, max = 8) {
  const vorn = [];
  const mitte = [];
  for (const s of liste) {
    const i = s.key.indexOf(q);
    if (i === 0) vorn.push(s);
    else if (i > 0 && mitte.length < max) mitte.push(s);
    if (vorn.length >= max) break;
  }
  return vorn.concat(mitte).slice(0, max);
}

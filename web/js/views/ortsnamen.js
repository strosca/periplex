// Ansicht „Ortsnamen-Karte“: Orte und Straßen in Deutschland nach Namensmustern
import { erstelleKarte, rasterKacheln } from '../basemap.js';
import { haversine } from '../geo.js';
import { ladeOrte } from '../orte.js';
import { h, fmtInt, fmt1, loadJSON, mapColors, kartenRand, zeigeKarte, beiLayoutwechsel } from '../ui.js';

const START = '-ingen';
const MAX_GRUPPEN = 3;
const DEUTSCHLAND = [[5.87, 47.27], [15.04, 55.06]];
const ARTEN_TEXT = ['Großstadt', 'Stadt', 'Dorf', 'Stadtteil', 'Stadtteil', 'Weiler'];
const OST = ['Brandenburg', 'Mecklenburg-Vorpommern', 'Sachsen', 'Sachsen-Anhalt', 'Thüringen'];
const STRASSEN_VORSCHLAEGE = ['Karl-Marx-', 'Thälmann', 'Adenauer', '-gasse', '-twiete', '-stieg', 'Bahnhof', '-allee', 'Hindenburg', '-chaussee'];

/**
 * Vergleichsform eines Ortsnamens: klein, ohne Klammerzusatz und ohne Lagezusatz,
 * damit „Esslingen am Neckar“ oder „Halle (Saale)“ auf ihre Endung geprüft werden können.
 */
function basis(name) {
  return name
    .toLowerCase()
    .replace(/\s*\(.*?\)/g, '')
    .replace(/\s*\/.*$/, '')
    .replace(/\s+(am|an|im|in|bei|ob|vor|unter|unterm|auf|zu|zum|zur|a\.|i\.|b\.|v\.)(\s|d\.).*$/, '')
    .trim();
}

/**
 * -ingen  Endung · Bad-  Anfang · *bach*  mit Platzhalter · sonst: kommt irgendwo vor.
 * Liefert null, wenn das Muster zu kurz ist. (Für Straßen übersetzt die API genauso.)
 */
export function musterZuRegex(muster, minLaenge = 2) {
  let s = muster.trim().toLowerCase();
  let anfang = false;
  let ende = false;
  if (s.startsWith('-')) { ende = true; s = s.slice(1); } else if (s.endsWith('-')) { anfang = true; s = s.slice(0, -1); }
  if (s.replace(/[*\s-]/g, '').length < minLaenge) return null;
  const stern = s.includes('*');
  const kern = s.split('*').map((t) => t.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  if (stern) return new RegExp(`^${kern}$`);
  if (ende) return new RegExp(`${kern}$`);
  if (anfang) return new RegExp(`^${kern}`);
  return new RegExp(kern);
}

let daten;
function ladeDaten() {
  daten ??= Promise.all([ladeOrte(), loadJSON('inhalt/endungen.json'), loadJSON('data/netze.json').catch(() => null)]).then(([orte, e, netze]) => {
    const proLand = new Array(orte.laender.length).fill(0);
    const b = new Array(orte.n);
    let amFluss = 0;
    for (let i = 0; i < orte.n; i++) {
      b[i] = basis(orte.name[i]);
      proLand[orte.land[i]]++;
      if (orte.fluss?.[i]) amFluss++;
    }
    return { netze, orte, basis: b, proLand, flussAnteil: orte.fluss ? amFluss / orte.n : null, endungen: e.endungen, entdecken: e.entdecken ?? [] };
  });
  return daten;
}

/**
 * Sucht nach Mustern in der räumlichen Verteilung. `g` ist eine Treffergruppe mit
 * Punkten und Zählung je Bundesland, `alleProLand` die Vergleichsbasis.
 * Liefert kurze Sätze und ob ein Zusammenhang mit Flüssen besteht.
 */
function findeAuffaelligkeiten(g, laender, alleProLand, d, sache) {
  const saetze = [];
  const n = g.anzahl;
  if (n < 8) return { saetze, fluss: false };
  const prozent = (x) => `${x >= 0.995 ? 'fast 100' : x < 0.1 ? fmt1(100 * x) : Math.round(100 * x)} %`;

  // Ost und West (Berlin bleibt außen vor, weil die Stadt geteilt war)
  const istOst = laender.map((l) => OST.includes(l));
  const berlin = laender.indexOf('Berlin');
  const summe = (arr, f) => arr.reduce((s, x, i) => s + (i !== berlin && f(i) ? x : 0), 0);
  const ost = summe(g.proLand, (i) => istOst[i]) / Math.max(1, summe(g.proLand, () => true));
  const ostBasis = summe(alleProLand, (i) => istOst[i]) / summe(alleProLand, () => true);
  if (ost >= 0.75) saetze.push(`${prozent(ost)} liegen in Ostdeutschland. Über alle ${sache} gerechnet sind es nur ${prozent(ostBasis)}.`);
  else if (ost <= ostBasis * 0.15) saetze.push(`Ein westdeutscher Name: Nur ${prozent(ost)} liegen in Ostdeutschland, sonst sind es ${prozent(ostBasis)}.`);

  // ein einzelnes Bundesland
  const spitze = g.proLand.indexOf(Math.max(...g.proLand));
  const anteil = g.proLand[spitze] / n;
  if (anteil >= 0.6 && alleProLand[spitze] / alleProLand.reduce((s, x) => s + x, 0) < anteil / 1.5) {
    saetze.push(`${prozent(anteil)} liegen allein in ${laender[spitze]}.`);
  }

  // sehr lokal: der Großteil in einem kleinen Umkreis
  const p = g.punkte;
  if (p.length >= 8) {
    const mitte = (werte) => [...werte].sort((a, b) => a - b)[Math.floor(werte.length / 2)];
    const lat0 = mitte(p.map((x) => x.lat));
    const lon0 = mitte(p.map((x) => x.lon));
    const dist = p.map((x) => haversine(lat0, lon0, x.lat, x.lon)).sort((a, b) => a - b);
    const r80 = dist[Math.floor(dist.length * 0.8)];
    if (r80 <= 120) {
      let stadt = '';
      let best = Infinity;
      for (let i = 0; i < d.orte.n && d.orte.art[i] <= 1; i++) {
        const km = haversine(lat0, lon0, d.orte.lat[i], d.orte.lon[i]);
        if (km < best) { best = km; stadt = d.orte.name[i]; }
      }
      saetze.push(`Sehr lokal: Vier von fünf liegen höchstens ${Math.round(r80 / 5) * 5} km von ${stadt} entfernt.`);
    } else {
      const nord = p.filter((x) => x.lat > 52).length / p.length;
      const sued = p.filter((x) => x.lat < 49.8).length / p.length;
      if (nord >= 0.85) saetze.push(`Ein norddeutscher Name: ${prozent(nord)} liegen nördlich der Linie Hannover–Berlin.`);
      else if (sued >= 0.85) saetze.push(`Ein süddeutscher Name: ${prozent(sued)} liegen südlich des Mains.`);
    }
  }

  // Nähe zu Flüssen (nur für Orte bekannt)
  let fluss = false;
  if (g.amFluss != null && d.flussAnteil != null && n >= 15) {
    const f = g.amFluss / n;
    if (f >= Math.max(0.5, 1.5 * d.flussAnteil)) {
      fluss = true;
      saetze.push(`${prozent(f)} liegen an einem Fluss oder Kanal. Über alle Orte gerechnet sind es ${prozent(d.flussAnteil)}.`);
    }
  }
  return { saetze: saetze.slice(0, 3), fluss };
}

export function mountOrtsnamen({ panel, mapEl, params, setParams, info }) {
  const state = {
    art: params.get('art') === 'strassen' ? 'strassen' : 'orte',
    q: params.has('q') ? params.get('q') : START,
    modus: params.get('modus') === 'dichte' ? 'dichte' : 'punkte',
    auffaellig: params.get('auff') !== '0',
    fluesse: params.has('fluss') ? params.get('fluss') === '1' : null, // null = automatisch
  };
  let d = null;
  let destroyed = false;
  let karteBereit = false;
  let gruppen = [];
  let flussAuto = false;
  let lauf = 0;
  const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'tip', offset: 8 });

  // ---------- Panel ----------
  const input = h('input', {
    type: 'search', class: 'search-input', value: state.q, autocomplete: 'off',
    spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Namensmuster',
  });
  const artWahl = h('div', { class: 'tabs', role: 'tablist' },
    [['orte', 'Orte'], ['strassen', 'Straßen']].map(([id, text]) => h('button', {
      type: 'button', role: 'tab', class: 'tab', 'data-art': id,
      onclick: () => { if (state.art !== id) { state.art = id; state.q = id === 'orte' ? START : 'Karl-Marx-'; input.value = state.q; aktualisiere(); } },
    }, text)));
  const hinweis = h('p', { class: 'hint' });
  const vorschlaege = h('div', { class: 'chips' });
  const modusWahl = h('div', { class: 'tabs tabs-klein', role: 'tablist' },
    [['punkte', 'Punkte'], ['dichte', 'Dichte']].map(([id, text]) => h('button', {
      type: 'button', role: 'tab', class: 'tab', 'data-modus': id,
      onclick: () => { state.modus = id; zeigeSchalter(); zeichne(); merke(); },
    }, text)));
  const schalter = (id, text, onchange) => {
    const box = h('input', { type: 'checkbox', class: 'schalter', id });
    box.addEventListener('change', () => onchange(box.checked));
    return { box, zeile: h('div', { class: 'schalter-zeile' }, h('label', { for: id }, text), box) };
  };
  const auffSchalter = schalter('auff-schalter', 'Auffälligkeiten erkennen', (an) => { state.auffaellig = an; aktualisiere(); });
  const flussSchalter = schalter('fluss-schalter', 'Flüsse hervorheben', (an) => { state.fluesse = an; zeichne(); merke(); });
  const ergebnis = h('div', { class: 'inhalt', 'data-details': true }, h('p', { class: 'muted' }, 'Lade Ortsnamen …'));
  const entdecken = h('div', { class: 'chips' });

  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = input.value; aktualisiere(); }, state.art === 'strassen' ? 350 : 120);
  });

  panel.dataset.tab = 'ortsnamen';
  panel.replaceChildren(
    h('div', { class: 'panel-inner' },
      h('h1', {}, 'Was verraten Namen über die Gegend?'),
      artWahl,
      h('div', { class: 'search' }, h('div', { class: 'search-field' }, input)),
      hinweis, vorschlaege,
      ergebnis,
      h('div', { class: 'optionen' }, modusWahl, auffSchalter.zeile, flussSchalter.zeile),
      h('div', { class: 'abschnitt' }, h('h2', {}, 'Zum Entdecken')),
      entdecken,
    ),
  );

  const merke = () => setParams({
    art: state.art === 'strassen' ? 'strassen' : '', q: state.q, modus: state.modus === 'dichte' ? 'dichte' : '',
    auff: state.auffaellig ? '' : '0', fluss: state.fluesse == null ? '' : state.fluesse ? '1' : '0',
  });
  const flussAn = () => state.fluesse ?? (state.auffaellig && flussAuto);

  function zeigeSchalter() {
    for (const b of artWahl.children) b.setAttribute('aria-selected', String(b.dataset.art === state.art));
    for (const b of modusWahl.children) b.setAttribute('aria-selected', String(b.dataset.modus === state.modus));
    for (const b of vorschlaege.children) b.setAttribute('aria-pressed', String(b.dataset.muster.toLowerCase() === state.q.trim().toLowerCase()));
    auffSchalter.box.checked = state.auffaellig;
    flussSchalter.box.checked = flussAn();
  }

  function zeigeVorschlaege() {
    const strassen = state.art === 'strassen';
    input.placeholder = strassen ? 'z. B. Karl-Marx-' : 'z. B. -ingen';
    hinweis.replaceChildren(...(strassen
      ? [h('code', {}, '-gasse'), ' Endung · ', h('code', {}, 'Karl-'), ' Anfang · ', h('code', {}, '*marx*'), ' irgendwo · bis zu drei mit Komma']
      : [h('code', {}, '-ingen'), ' Endung · ', h('code', {}, 'Bad-'), ' Anfang · ', h('code', {}, '*bach*'), ' irgendwo · bis zu drei mit Komma']));
    const liste = strassen ? STRASSEN_VORSCHLAEGE : d.endungen.map((e) => e.muster[0]);
    vorschlaege.replaceChildren(...liste.map((m) => h('button', {
      type: 'button', class: 'chip', 'data-muster': m, onclick: () => { state.q = m; input.value = m; aktualisiere(); },
    }, m)));
    entdecken.replaceChildren(...d.entdecken.map((e) => h('button', {
      type: 'button', class: 'chip chip-entdecken',
      onclick: () => { state.art = e.art ?? 'orte'; state.q = e.q; state.fluesse = null; input.value = e.q; aktualisiere(); panel.scrollTop = 0; zeigeKarte(); },
    }, e.titel)));
  }

  // ---------- Suche ----------
  const farben = () => { const c = mapColors(); return [c.breite, c.laenge, c.drei]; };
  const muster = () => state.q.split(',').map((m) => m.trim()).filter(Boolean).slice(0, MAX_GRUPPEN);

  function sucheOrte() {
    const { orte } = d;
    const gr = muster().map((m, g) => ({
      muster: m, regex: musterZuRegex(m), farbe: farben()[g], anzahl: 0, amFluss: orte.fluss ? 0 : null,
      punkte: [], proLand: new Array(orte.laender.length).fill(0), bekannte: [],
    }));
    const aktiv = gr.filter((g) => g.regex);
    for (let i = 0; i < orte.n && aktiv.length; i++) {
      const b = d.basis[i];
      for (const g of aktiv) {
        if (!g.regex.test(b)) continue;
        g.anzahl++;
        g.proLand[orte.land[i]]++;
        if (orte.fluss?.[i]) g.amFluss++;
        g.punkte.push({ lat: orte.lat[i], lon: orte.lon[i], name: orte.name[i], zusatz: ARTEN_TEXT[orte.art[i]] });
        break; // jeder Ort zählt nur für das erste passende Muster
      }
    }
    for (const g of aktiv) g.bekannte = g.punkte.slice(0, 12).map((p) => ({ text: p.name, lat: p.lat, lon: p.lon }));
    return { gruppen: gr, laender: orte.laender, alleProLand: d.proLand, gesamt: orte.n, sache: 'Orte' };
  }

  async function sucheStrassen() {
    const gr = await Promise.all(muster().map(async (m, g) => {
      const leer = { muster: m, regex: null, farbe: farben()[g], anzahl: 0, amFluss: null, punkte: [], proLand: [], bekannte: [] };
      if (!musterZuRegex(m, 3)) return leer;
      const res = await fetch(`api/strassen?q=${encodeURIComponent(m)}`);
      if (!res.ok) throw new Error(res.status);
      const r = await res.json();
      return {
        ...leer, regex: true, anzahl: r.stellen, namen: r.namen, proLand: r.pro_land, laender: r.laender, alleProLand: r.alle_pro_land,
        punkte: r.punkte.map(([lat, lon, land, name]) => ({ lat, lon, name, zusatz: r.laender[land] })),
        bekannte: r.haeufigste.map(([name, n]) => ({ text: `${name} · ${fmtInt(n)}` })),
      };
    }));
    const erste = gr.find((g) => g.regex);
    return {
      gruppen: gr, laender: erste?.laender ?? [], alleProLand: erste?.alleProLand ?? [],
      gesamt: (erste?.alleProLand ?? []).reduce((s, x) => s + x, 0), sache: 'Straßen',
    };
  }

  // ---------- Darstellung ----------
  async function aktualisiere() {
    if (!d || destroyed) return;
    const meinLauf = ++lauf;
    merke();
    zeigeVorschlaege();
    zeigeSchalter();
    let fund;
    try {
      fund = state.art === 'strassen' ? await sucheStrassen() : sucheOrte();
    } catch (err) {
      console.error(err);
      if (meinLauf === lauf) ergebnis.replaceChildren(h('p', { class: 'fehler' }, 'Die Straßennamen konnten nicht abgefragt werden. Läuft die API, und wurde pipeline/45_netze.py ausgeführt?'));
      return;
    }
    if (meinLauf !== lauf || destroyed) return;
    gruppen = fund.gruppen;
    zeigeErgebnis(fund);
    zeigeSchalter();
    zeichne();
  }

  function zeigeErgebnis({ laender, alleProLand, gesamt, sache }) {
    const aktiv = gruppen.filter((g) => g.regex);
    const strassen = state.art === 'strassen';
    flussAuto = false;
    if (!aktiv.length) {
      info.zeige({ wert: '–', text: 'Namensmuster eingeben' });
      ergebnis.replaceChildren(h('p', { class: 'muted' }, strassen
        ? 'Gib mindestens drei Buchstaben ein, zum Beispiel -gasse oder Goethe.'
        : 'Gib mindestens zwei Buchstaben ein, zum Beispiel -hausen oder Neu-.'));
      return;
    }
    const summe = aktiv.reduce((s, g) => s + g.anzahl, 0);
    const teile = [];
    const anteil = (100 * summe) / gesamt;
    const anteilText = `${anteil < 0.1 ? 'weniger als 0,1' : fmt1(anteil)} % aller ${sache}`;
    info.zeige({
      wert: fmtInt(summe),
      einheit: `${strassen ? 'Straßen' : summe === 1 ? 'Ort' : 'Orte'} mit ${aktiv.map((g) => g.muster).join(', ')}`,
      text: [summe ? anteilText : 'Kein Treffer', strassen && aktiv[0].namen > 1 && aktiv.length === 1 ? `${fmtInt(aktiv[0].namen)} Namen` : ''].filter(Boolean).join(' · '),
      farbe: aktiv[0].farbe,
    });

    if (aktiv.length === 1) {
      const g = aktiv[0];
      teile.push(h('div', { class: 'ergebnis ergebnis-pille' },
        h('div', { class: 'zahl', style: `color:${g.farbe}` }, fmtInt(summe)),
        h('p', { class: 'zahl-text' }, strassen ? 'Straßen passen' : summe === 1 ? 'Ort passt' : 'Orte passen', ' auf ', h('strong', {}, g.muster),
          summe ? ` – ${anteilText}.` : '.',
          strassen && g.namen > 1 ? ` Dahinter stecken ${fmtInt(g.namen)} verschiedene Namen.` : '')));
    } else {
      teile.push(h('ul', { class: 'legende' }, aktiv.map((g) => h('li', {},
        h('span', { class: 'legende-punkt', style: `background:${g.farbe}` }),
        h('strong', {}, g.muster), h('span', { class: 'legende-zahl' }, `${fmtInt(g.anzahl)} ${sache}`)))));
    }

    if (state.auffaellig && summe) {
      const funde = aktiv.map((g) => ({ g, ...findeAuffaelligkeiten(g, laender, alleProLand, d, sache) })).filter((f) => f.saetze.length);
      flussAuto = funde.some((f) => f.fluss);
      for (const f of funde) {
        teile.push(h('article', { class: 'fakt-haupt fakt-text', style: `border-left-color:${f.g.farbe}` },
          h('div', { class: 'eyebrow' }, aktiv.length > 1 ? `Auffällig bei ${f.g.muster}` : 'Auffällig'),
          h('ul', { class: 'punkte' }, f.saetze.map((s) => h('li', {}, s)))));
      }
    }

    if (!strassen) {
      const erklaerung = aktiv.map((g) => d.endungen.find((e) => e.muster.includes(g.muster.toLowerCase()))).filter(Boolean);
      for (const e of new Set(erklaerung)) {
        teile.push(h('details', { class: 'mehr' }, h('summary', {}, `Woher kommt ${e.muster[0]}?`),
          h('div', { class: 'erklaerung' }, h('h2', {}, e.titel), h('p', {}, e.text))));
      }
    }

    if (summe) {
      for (const g of aktiv) {
        const hochburgen = g.proLand
          .map((n, land) => ({ land: laender[land], n, anteil: (100 * n) / alleProLand[land] }))
          .filter((x) => x.n >= 3)
          .sort((a, b) => b.anteil - a.anteil)
          .slice(0, 3);
        if (!hochburgen.length) continue;
        const max = hochburgen[0].anteil;
        teile.push(h('div', { class: 'abschnitt' }, h('h2', {}, aktiv.length > 1 ? `Hochburgen von ${g.muster}` : 'Hochburgen'),
          h('p', { class: 'muted' }, `Anteil an allen ${strassen ? 'Straßen' : 'Orten'} des Bundeslands`)));
        teile.push(h('ul', { class: 'balken' }, hochburgen.map((x) => h('li', {},
          h('span', { class: 'balken-name' }, x.land),
          h('span', { class: 'balken-wert' }, `${x.anteil < 10 ? fmt1(x.anteil) : fmtInt(x.anteil)} % · ${fmtInt(x.n)}`),
          h('span', { class: 'balken-spur' }, h('span', { style: `width:${Math.max(2, (100 * x.anteil) / max)}%;background:${g.farbe}` }))))));
      }
      const bekannte = aktiv.flatMap((g) => g.bekannte.slice(0, Math.ceil(10 / aktiv.length)).map((b) => ({ ...b, farbe: g.farbe })));
      teile.push(h('div', { class: 'abschnitt' }, h('h2', {}, strassen ? 'Die häufigsten' : 'Die bekanntesten')));
      teile.push(h('div', { class: 'chips' }, bekannte.map((b) => h('button', {
        type: 'button', class: 'chip chip-ort', style: `--punkt:${b.farbe}`, disabled: b.lat == null,
        onclick: () => { zeigeKarte(); map?.flyTo({ center: [b.lon, b.lat], zoom: 10.5 }); },
      }, b.text))));
    }
    ergebnis.replaceChildren(...teile);
  }

  // ---------- Karte ----------
  let map = null;
  let karte = null;

  function ebenen() {
    if (map.getSource('treffer')) return;
    const c = mapColors();
    map.addSource('treffer', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    // ein Schleier über der Basiskarte lässt die Punkte hervortreten
    map.addLayer({ id: 'schleier', type: 'background', paint: { 'background-color': c.schleier, 'background-opacity': 0.45 } });
    const farbe = ['match', ['get', 'g'], 0, c.breite, 1, c.laenge, c.drei];
    for (let g = 0; g < MAX_GRUPPEN; g++) {
      const f = [c.breite, c.laenge, c.drei][g];
      map.addLayer({
        id: `dichte-${g}`, type: 'heatmap', source: 'treffer', filter: ['==', ['get', 'g'], g],
        paint: {
          'heatmap-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 4, 8, 8, 28, 11, 60],
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 4, 0.5, 9, 1.2],
          'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(0,0,0,0)', 0.15, transparent(f, 0.25), 0.6, transparent(f, 0.7), 1, f],
          'heatmap-opacity': 0.85,
        },
      });
    }
    map.addLayer({
      id: 'punkte', type: 'circle', source: 'treffer',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 2.2, 8, 3.5, 11, 6],
        'circle-color': farbe,
        'circle-opacity': 0.8,
        'circle-stroke-color': c.surface,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, 0, 8, 1],
      },
    });
    karteBereit = true;
  }

  function transparent(hex, a) {
    const n = parseInt(hex.replace('#', ''), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function zeigeDeutschland() {
    map.setPadding(kartenRand(mapEl)); // Deutschland in den sichtbaren Teil der Karte rücken
    map.fitBounds(DEUTSCHLAND, { padding: 24, animate: false });
  }

  function baueKarte() {
    karte = erstelleKarte({ container: mapEl, center: [10.4, 51.2], zoom: 5, onStil: () => { ebenen(); zeichne(); } });
    map = karte.map;
    zeigeDeutschland();
    const zeigeTip = (e) => {
      const f = e.features[0];
      map.getCanvas().style.cursor = 'pointer';
      tip.setLngLat(f.geometry.coordinates).setText(`${f.properties.name} · ${f.properties.zusatz}`).addTo(map);
    };
    map.on('mousemove', 'punkte', zeigeTip);
    map.on('click', 'punkte', zeigeTip);
    map.on('mouseleave', 'punkte', () => { map.getCanvas().style.cursor = ''; tip.remove(); });
  }

  function zeichne() {
    if (!karteBereit || !d) return;
    const features = [];
    gruppen.forEach((g, nr) => {
      for (const p of g.punkte) {
        features.push({ type: 'Feature', properties: { g: nr, name: p.name, zusatz: p.zusatz }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });
      }
    });
    map.getSource('treffer').setData({ type: 'FeatureCollection', features });
    const dichte = state.modus === 'dichte';
    map.setLayoutProperty('punkte', 'visibility', dichte ? 'none' : 'visible');
    for (let g = 0; g < MAX_GRUPPEN; g++) map.setLayoutProperty(`dichte-${g}`, 'visibility', dichte ? 'visible' : 'none');
    // Flüsse als eigene Kacheln, erst beim ersten Einschalten geladen
    if (flussAn() && d.netze?.fluesse?.kacheln && !map.getSource('fluss-bild')) {
      map.addSource('fluss-bild', rasterKacheln(d.netze.fluesse));
      map.addLayer({ id: 'fluss-bild', type: 'raster', source: 'fluss-bild', paint: { 'raster-opacity': 0.95 } }, 'dichte-0');
    }
    if (map.getLayer('fluss-bild')) map.setLayoutProperty('fluss-bild', 'visibility', flussAn() ? 'visible' : 'none');
  }

  // ---------- Start ----------
  ladeDaten()
    .then((geladen) => { if (!destroyed) { d = geladen; aktualisiere(); } })
    .catch((err) => {
      console.error(err);
      ergebnis.replaceChildren(h('p', { class: 'fehler' }, 'Die Ortsnamen konnten nicht geladen werden. Wurde pipeline/40_orte.py ausgeführt?'));
    });
  try {
    baueKarte();
  } catch (err) {
    console.error(err);
    mapEl.replaceChildren(h('p', { class: 'karten-fehler' }, 'Die Karte konnte nicht geladen werden. Wurde pipeline/30_basiskarte.py ausgeführt?'));
  }

  const abmelden = beiLayoutwechsel(() => { map?.resize(); if (map) zeigeDeutschland(); });

  return {
    onTheme() { karteBereit = false; karte?.wechsleTheme(); aktualisiere(); },
    destroy() {
      destroyed = true;
      abmelden();
      clearTimeout(timer);
      tip.remove();
      map?.remove();
    },
  };
}

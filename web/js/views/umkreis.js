// Ansicht „Wie viele Menschen leben um dich herum?“
import * as geo from '../geo.js';
import { erstelleKarte, rasterKacheln } from '../basemap.js';
import { erstelleSuche, filtere } from '../suche.js';
import { ladeOrte, sucheOrte, naechsterOrt } from '../orte.js';
import { h, faktenBlock, fmtInt, fmt1, fmtKm, fmtPop, norm, toast, loadJSON, mapColors, kartenRand, freieFlaeche, zeigeKarte, beiLayoutwechsel } from '../ui.js';

const R_MIN = 1;
const R_MAX = 5000;
const START = { lat: 50.1109, lon: 8.6821, r: 25, name: 'Frankfurt am Main' };
const SCHNELL = [10, 100, 500, 2000, 5000];
const SYMBOL_KARTE = 'M9 4.500L3.500 7v12.500L9 17l6 2.500 5.500-2.500V4.500L15 7 9 4.500zM9 4.500V17M15 7v12.500';
const SYMBOL_GLOBUS = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c-3.200 3-3.200 15 0 18M12 3c3.200 3 3.200 15 0 18';
const SYMBOL_TEILEN = 'M12 15V3.500M8 7l4-3.500L16 7M6.500 11H5v9.500h14V11h-1.500';
const LAT_MAX = 84; // so weit nach Norden und Süden darf der Mittelpunkt liegen

// Kennzahlen, zwischen denen sich umschalten lässt
const METRIKEN = [['einwohner', 'Einwohner'], ['schienen', 'Gleise'], ['fluesse', 'Flüsse'], ['gipfel', 'Gipfel']];
const EBENEN_TEXT = { einwohner: 'Bevölkerungsdichte einblenden', schienen: 'Gleise hervorheben', fluesse: 'Flüsse hervorheben' };
const QUELLEN = [
  ['zensus', 'Zensus 2022', 'Deutschland · 100 m · gezählt'],
  ['eurostat', 'Eurostat 2021', 'Europa · 1 km · gezählt'],
  ['ghsl', 'GHSL 2025', 'übrige Welt · 1 km · geschätzt'],
];
// Radius, der beim Auswählen eines Ortes vorgeschlagen wird: Großstadt, Stadt, Dorf, Stadtteil, Stadtteil, Weiler
const RADIUS_NACH_ART = [15, 5, 2, 2, 2, 1];

// Regler: logarithmisch, damit kleine Radien fein einstellbar bleiben
const reglerZuKm = (s) => rundeRadius(R_MIN * (R_MAX / R_MIN) ** (s / 1000));
const kmZuRegler = (km) => Math.round((1000 * Math.log(km / R_MIN)) / Math.log(R_MAX / R_MIN));
function rundeRadius(km) {
  const r = Math.min(R_MAX, Math.max(R_MIN, km));
  if (r < 10) return Math.round(r * 2) / 2;
  if (r < 100) return Math.round(r);
  if (r < 300) return Math.round(r / 5) * 5;
  if (r < 1000) return Math.round(r / 10) * 10;
  return Math.round(r / 50) * 50;
}
const fmtRadius = (km) => `${km < 10 && km % 1 ? fmt1(km) : fmtInt(km)}\u00a0km`;

let daten;
function ladeDaten() {
  daten ??= Promise.all([
    loadJSON('inhalt/vergleiche.json'),
    loadJSON('data/welt-deutschland.json'),
    ladeOrte().catch(() => null), // ohne Ortsliste funktioniert alles außer Suche und Ortsnamen
    loadJSON('data/dichte.json').catch(() => null),
    loadJSON('data/welt-staedte.json').catch(() => []),
    loadJSON('data/dichte-welt.json').catch(() => null),
    loadJSON('data/netze.json').catch(() => null),
  ]).then(([vergleiche, deutschland, orte, dichte, staedte, dichteWelt, netze]) => ({
    netze,
    dichte,
    dichteWelt,
    vergleiche,
    deutschland: geo.prepare(deutschland),
    orte,
    staedte: staedte
      .filter((s) => s[1] !== 'Deutschland')
      .map(([name, land, lat, lon, pop]) => ({ name, zusatz: land, lat, lon, einw: pop, ballungsraum: true, key: norm(name) })),
  }));
  return daten;
}

export function mountUmkreis({ panel, mapEl, params, setParams, setAktionen, info }) {
  const hatOrt = params.has('lat') && params.has('lon');
  const state = {
    lat: begrenze(parseFloat(params.get('lat')), -LAT_MAX, LAT_MAX, START.lat),
    lon: geo.wrapLon(begrenze(parseFloat(params.get('lon')), -360, 360, START.lon)),
    r: rundeRadius(begrenze(parseFloat(params.get('r')), R_MIN, R_MAX, START.r)),
    name: params.get('name') || (hatOrt ? '' : START.name),
    ergebnis: null,
    globus: params.get('ansicht') !== 'karte',
    metrik: METRIKEN.some(([id]) => id === params.get('m')) ? params.get('m') : 'einwohner',
    // Kartenebene zur Kennzahl: Dichte ist anfangs aus, Gleise und Flüsse sind an
    ebene: { einwohner: params.get('dichte') === '1', schienen: true, fluesse: true },
    ortEinw: parseInt(params.get('ew'), 10) || 0, // Einwohnerzahl des gewählten Ortes selbst
  };
  const faktenZustand = { offen: false };
  let d = null;
  let destroyed = false;
  let karteBereit = false;

  // ---------- Panel ----------
  const zahl = h('div', { class: 'zahl', 'aria-live': 'polite' }, '…');
  const zahlText = h('p', { class: 'zahl-text' });
  const regler = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: kmZuRegler(state.r), class: 'regler', 'aria-label': 'Radius' });
  const reglerWert = h('output', { class: 'regler-wert' });
  const schnell = h('div', { class: 'chips' }, SCHNELL.map((km) => h('button', {
    type: 'button', class: 'chip', 'data-km': km, onclick: () => { state.r = km; aktualisiere({ einpassen: true }); },
  }, `${km} km`)));
  const vergleiche = h('div', { 'data-details': true });
  const metrikWahl = h('div', { class: 'tabs', role: 'tablist' }, METRIKEN.map(([id, text]) => h('button', {
    type: 'button', role: 'tab', class: 'tab', 'data-metrik': id,
    onclick: () => { state.metrik = id; if (state.ergebnis) zeigeErgebnis(state.ergebnis); zeigeEbenen(); aktualisiere({ ohneAbfrage: true }); },
  }, text)));
  const ortZeile = h('p', { class: 'ort-einwohner', hidden: true });
  const dichteSchalter = h('input', { type: 'checkbox', class: 'schalter', id: 'dichte-schalter' });
  const dichteText = h('label', { for: 'dichte-schalter' });
  const dichteZeile = h('div', { class: 'schalter-zeile' }, dichteText, dichteSchalter);
  const dichteLegende = h('div', { class: 'legende-verlauf', hidden: true },
    h('span', {}, 'dünn'), h('span', { class: 'verlauf' }), h('span', {}, 'dicht besiedelt'));
  dichteSchalter.addEventListener('change', () => { state.ebene[state.metrik] = dichteSchalter.checked; zeigeEbenen(); aktualisiere({ ohneAbfrage: true }); });
  const suche = erstelleSuche({
    placeholder: 'Ort suchen, z. B. Leipzig',
    finde,
    onWahl: (o) => {
      // Radius passend zur Größe des Ortes, dazu seine eigene Einwohnerzahl
      state.r = o.art != null ? RADIUS_NACH_ART[o.art] : 25;
      setzeOrt(o.lat, o.lon, o.name, true, o.einw ? { n: o.einw, ballungsraum: !!o.ballungsraum } : null);
    },
  });

  const quellenPanel = h('div', { class: 'quellen-panel', hidden: true }); // Herkunft der Zahl, Handy-Ansicht

  regler.addEventListener('input', () => { state.r = reglerZuKm(+regler.value); aktualisiere({}); });
  regler.addEventListener('change', () => aktualisiere({ einpassen: true }));

  panel.dataset.tab = 'umkreis';
  panel.replaceChildren(
    h('div', { class: 'panel-inner' },
      h('h1', {}, 'Was liegt um dich herum?'),
      metrikWahl,
      h('div', { class: 'search' }, suche,
        h('button', { type: 'button', class: 'btn btn-quiet', title: 'Meinen Standort verwenden', onclick: standort }, h('span', {}, 'Standort'))),
      h('div', { class: 'radius' },
        h('div', { class: 'radius-kopf' }, h('label', { class: 'eyebrow' }, 'Radius'), reglerWert),
        regler, schnell),
      h('div', { class: 'ergebnis ergebnis-pille' }, zahl, zahlText, ortZeile),
      vergleiche,
      dichteZeile, dichteLegende,
      quellenPanel,
    ),
  );
  // Herkunft der Zahl, unten rechts auf der Karte
  const quellenKarte = h('div', { class: 'quellen-karte', hidden: true });
  mapEl.parentElement.append(quellenKarte);

  function zeigeAktionen() {
    setAktionen([
      { text: state.globus ? 'Flache Karte' : 'Globus', titel: 'Zwischen Globus und flacher Karte wechseln', symbol: state.globus ? SYMBOL_KARTE : SYMBOL_GLOBUS, onclick: wechsleAnsicht },
      { text: 'Bild', titel: 'Ergebnis als Bild teilen oder speichern', symbol: SYMBOL_TEILEN, onclick: () => teileBild() },
    ]);
  }
  function wechsleAnsicht() {
    state.globus = !state.globus;
    karte?.setzeProjektion(state.globus ? 'globe' : 'mercator');
    zeigeAktionen();
  zeigeEbenen();
    aktualisiere({ einpassen: true });
  }
  zeigeAktionen();
  zeigeEbenen();

  /** Deutsche Städte zuerst, dann Städte weltweit, dann Dörfer und Stadtteile. */
  function finde(q) {
    if (!d) return [];
    const de = d.orte ? sucheOrte(d.orte, q, 8) : [];
    const welt = filtere(d.staedte, norm(q), 5);
    return [...de.filter((o) => o.art <= 1), ...welt, ...de.filter((o) => o.art > 1)].slice(0, 8);
  }

  function standort() {
    if (!navigator.geolocation) return toast('Dein Browser gibt keinen Standort frei');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude: lat, longitude: lon } = pos.coords;
        setzeOrt(lat, lon, '', true);
      },
      () => toast('Standort nicht verfügbar'),
      { maximumAge: 600000, timeout: 10000 },
    );
  }

  function setzeOrt(lat, lon, name, einpassen, einw = null) {
    state.lat = begrenze(lat, -LAT_MAX, LAT_MAX, START.lat);
    state.lon = geo.wrapLon(lon);
    state.name = name;
    state.ortEinw = einw?.n ?? 0;
    state.ortBallungsraum = !!einw?.ballungsraum;
    if (einpassen) zeigeKarte();
    aktualisiere({ einpassen });
  }

  function ortsName() {
    if (state.name) return state.name;
    if (!d) return '';
    const inDeutschland = d.orte ? naechsterOrt(d.orte, state.lat, state.lon) : '';
    if (inDeutschland) return inDeutschland;
    let best = '';
    let bestKm = 20;
    for (const s of d.staedte) {
      if (Math.abs(s.lat - state.lat) > 0.3) continue;
      const km = geo.haversine(state.lat, state.lon, s.lat, s.lon);
      if (km < bestKm) { best = s.name; bestKm = km; }
    }
    return best;
  }

  // ---------- Abfrage: immer nur eine Anfrage gleichzeitig, die neueste gewinnt ----------
  let laeuft = false;
  let offen = false;
  async function frage() {
    if (laeuft) { offen = true; return; }
    laeuft = true;
    const { lat, lon, r } = state;
    try {
      const res = await fetch(`api/einwohner?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&r=${r}`);
      if (!res.ok) throw new Error(res.status);
      const json = await res.json();
      if (destroyed) return;
      if (lat === state.lat && lon === state.lon && r === state.r) zeigeErgebnis(json);
    } catch (err) {
      console.error(err);
      if (!destroyed) {
        zahl.textContent = '–';
        info.zeige({ wert: '–', text: 'Keine Verbindung zum Server' });
        zahlText.textContent = 'Die Einwohnerzahl konnte nicht abgefragt werden. Läuft die API?';
        vergleiche.replaceChildren();
      }
    } finally {
      laeuft = false;
      if (offen && !destroyed) { offen = false; frage(); }
    }
  }

  // ---------- Ergebnis ----------
  let gezeigt = 0;
  let animation = 0;
  function zaehleAuf(zielwert, einheit = '') {
    cancelAnimationFrame(animation);
    const von = gezeigt;
    const start = performance.now();
    const dauer = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 350;
    const schritt = (t) => {
      const p = dauer ? Math.min(1, (t - start) / dauer) : 1;
      gezeigt = Math.round(von + (zielwert - von) * (1 - (1 - p) ** 3));
      zahl.textContent = fmtInt(gezeigt) + einheit;
      info.setzeWert(zahl.textContent);
      if (p < 1) animation = requestAnimationFrame(schritt);
    };
    animation = requestAnimationFrame(schritt);
  }

  /** erg = Antwort der API: einwohner, quellen, schienen_km, fluesse_km, gipfel */
  function zeigeErgebnis(erg) {
    state.ergebnis = erg;
    const name = ortsName();
    const wo = `im Umkreis von ${fmtRadius(state.r)}${name ? ` um ${name}` : ''}`;
    const kurzWo = `${fmtRadius(state.r)}${name ? ` um ${name}` : ' Umkreis'}`;
    let saetze = [];
    if (state.metrik === 'einwohner') {
      info.zeige({ einheit: erg.einwohner === 1 ? 'Mensch' : 'Menschen', text: kurzWo });
      zaehleAuf(erg.einwohner);
      zahlText.textContent = `${erg.einwohner === 1 ? 'Mensch lebt' : 'Menschen leben'} ${wo}.`;
      saetze = d ? baueVergleiche(erg, state.r, d.vergleiche, ganzInDeutschland()) : [];
    } else if (state.metrik === 'gipfel') {
      const g = erg.gipfel;
      info.zeige({ einheit: g ? g.name : 'kein Gipfel', text: kurzWo });
      if (g) {
        zaehleAuf(g.hoehe, '\u00a0m');
        zahlText.textContent = `hoch ist ${g.name}, der höchste benannte Gipfel ${wo}.`;
        const km = geo.haversine(state.lat, state.lon, g.lat, g.lon);
        saetze = [['Wo', km < 1 ? 'Du stehst praktisch darauf.' : `${g.name} liegt ${fmtKm(km)} ${geo.richtung(geo.bearing(state.lat, state.lon, g.lat, g.lon))} vom Mittelpunkt.`]];
        if (g.anzahl > 1) saetze.push(['Anzahl', `Im Kreis liegen ${fmtInt(g.anzahl)} benannte Berge und Gipfel.`]);
      } else {
        zaehleAuf(0, '\u00a0m');
        zahlText.textContent = `Kein benannter Gipfel ${wo}.`;
      }
    } else {
      const km = state.metrik === 'schienen' ? erg.schienen_km : erg.fluesse_km;
      const was = state.metrik === 'schienen' ? 'Gleise' : 'Flüsse und Kanäle';
      info.zeige({ einheit: state.metrik === 'schienen' ? 'Gleise' : 'Flüsse', text: kurzWo });
      if (km == null) {
        cancelAnimationFrame(animation);
        zahl.textContent = '–';
        info.setzeWert('–');
        zahlText.textContent = 'Diese Daten fehlen. Wurde pipeline/45_netze.py ausgeführt?';
      } else {
        zaehleAuf(Math.round(km), '\u00a0km');
        zahlText.textContent = `${was} liegen ${wo}.`;
        saetze = baueStrecken(km, state.r, state.metrik, ganzInDeutschland(), erg.gesamt_km?.[state.metrik]);
      }
    }
    const block = faktenBlock(saetze, faktenZustand, state.metrik === 'einwohner' ? 'Weitere Vergleiche' : 'Mehr dazu');
    vergleiche.replaceChildren(...(block ? [block] : []));

    const zeigeOrt = state.metrik === 'einwohner' && state.ortEinw > 0 && state.name;
    ortZeile.hidden = !zeigeOrt;
    if (zeigeOrt) {
      ortZeile.replaceChildren(h('strong', {}, state.name), state.ortBallungsraum ? ' als Ballungsraum: ' : ' selbst: ',
        h('strong', {}, fmtInt(state.ortEinw)), ` Einwohner (${state.ortBallungsraum ? 'Natural Earth' : 'laut OpenStreetMap'})`);
    }
    zeigeQuellen(erg);
    zeigeGipfel(erg);
  }

  /** Listet unten rechts auf, woher die gezeigte Zahl stammt. */
  function zeigeQuellen(erg) {
    let zeilen;
    if (state.metrik === 'einwohner') {
      zeilen = QUELLEN.filter(([id]) => erg.quellen[id] > 0).map(([id, name, art]) =>
        [id, name, art, erg.quellen[id] < 1e4 ? fmtInt(erg.quellen[id]) : fmtPop(erg.quellen[id])]);
    } else if (state.metrik === 'gipfel') {
      zeilen = [['osm', 'GeoNames', 'weltweit · benannte Berge und Gipfel', '']];
    } else {
      zeilen = [['osm', 'OpenStreetMap', 'nur Deutschland · November 2026', '']];
    }
    quellenKarte.hidden = !zeilen.length;
    quellenPanel.hidden = !zeilen.length;
    for (const ziel of [quellenKarte, quellenPanel]) ziel.replaceChildren(
      h('div', { class: 'eyebrow' }, state.metrik === 'einwohner' ? 'Zusammengezählt aus' : 'Quelle'),
      ...zeilen.map(([id, name, art, wert]) => h('div', { class: `quelle quelle-${id}` },
        h('span', { class: 'quelle-farbe' }),
        h('span', { class: 'quelle-name' }, h('strong', {}, name), h('span', {}, art)),
        h('span', { class: 'quelle-zahl' }, wert))),
    );
  }

  /** Markiert den höchsten Gipfel auf der Karte, solange die Kennzahl „Gipfel“ gewählt ist. */
  let gipfelMarke = null;
  function zeigeGipfel(erg) {
    gipfelMarke?.remove();
    gipfelMarke = null;
    const g = erg?.gipfel;
    if (state.metrik !== 'gipfel' || !g || !map) return;
    const node = h('div', { class: 'pin pin-gipfel' }, h('span', { class: 'pin-dot' }), h('span', { class: 'pin-label' }, `${g.name} · ${fmtInt(g.hoehe)} m`));
    gipfelMarke = new maplibregl.Marker({ element: node, anchor: 'center' }).setLngLat([g.lon, g.lat]).addTo(map);
  }

  /** Liegt der Kreis (bis auf Kleinigkeiten wie eine Flussmündung) vollständig in Deutschland? */
  function ganzInDeutschland() {
    if (!d) return false;
    let draussen = 0;
    for (let kurs = 0; kurs < 360; kurs += 10) {
      const [lon, lat] = geo.ziel(state.lat, state.lon, state.r, kurs);
      if (!geo.featureAt(d.deutschland, lon, lat)) draussen++;
    }
    return draussen <= 2;
  }

  // ---------- Karte ----------
  let map = null;
  let karte = null;
  let mitte = null;
  let griff = null;

  function ebenen() {
    const c = mapColors();
    if (map.getSource('kreis')) return;
    map.addSource('kreis', { type: 'geojson', data: kreisDaten() });
    map.addLayer({ id: 'kreis-flaeche', type: 'fill', source: 'kreis', paint: { 'fill-color': c.breite, 'fill-opacity': 0.13 } });
    map.addLayer({ id: 'kreis-rand', type: 'line', source: 'kreis', paint: { 'line-color': c.breite, 'line-width': 2.5 } });
    karteBereit = true;
    zeigeEbenen();
  }

  /**
   * Blendet die Kartenebene ein, die zur gewählten Kennzahl passt: Bevölkerungsdichte,
   * Gleise oder Flüsse. Ebenen werden erst angelegt, wenn sie zum ersten Mal gebraucht werden.
   */
  function zeigeEbenen() {
    for (const b of metrikWahl.children) b.setAttribute('aria-selected', String(b.dataset.metrik === state.metrik));
    const hatEbene = state.metrik in EBENEN_TEXT;
    dichteZeile.hidden = !hatEbene;
    if (hatEbene) {
      dichteText.textContent = EBENEN_TEXT[state.metrik];
      dichteSchalter.checked = state.ebene[state.metrik];
    }
    const an = (m) => state.metrik === m && state.ebene[m];
    dichteLegende.hidden = !an('einwohner') || !d?.dichteWelt;
    if (d?.dichteWelt) dichteLegende.querySelector('.verlauf').style.background = `linear-gradient(90deg, ${d.dichteWelt.farben.join(', ')})`;
    if (!karteBereit) return;
    const ersteSchrift = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;

    if (an('einwohner') && d?.dichteWelt && !map.getSource('dichte-welt')) {
      // weltweit als Kacheln, darüber beim Hineinzoomen das feinere Bild für Deutschland
      map.addSource('dichte-welt', rasterKacheln({ kacheln: d.dichteWelt.kacheln, maxzoom: d.dichteWelt.maxzoom }));
      map.addLayer({ id: 'dichte-welt', type: 'raster', source: 'dichte-welt', paint: { 'raster-opacity': 0.8 } }, ersteSchrift);
      if (d.dichte) {
        map.addSource('dichte-de', { type: 'image', url: d.dichte.bild, coordinates: d.dichte.ecken });
        map.addLayer({ id: 'dichte-de', type: 'raster', source: 'dichte-de', minzoom: 6.5, paint: { 'raster-opacity': 0.85 } }, ersteSchrift);
      }
    }
    // Gleise und Flüsse: eigene Kacheln für Deutschland (in der Basiskarte stehen sie erst ab hohem Zoom)
    for (const [metrik, id, info] of [['schienen', 'gleis-bild', d?.netze?.gleise], ['fluesse', 'fluss-bild', d?.netze?.fluesse]]) {
      if (an(metrik) && info?.kacheln && !map.getSource(id)) {
        map.addSource(id, rasterKacheln(info));
        map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': 0.95 } }, ersteSchrift);
      }
    }
    for (const l of map.getStyle().layers) {
      const m = l.id.startsWith('dichte-') ? 'einwohner' : l.id.startsWith('gleis-') ? 'schienen' : l.id.startsWith('fluss-') ? 'fluesse' : null;
      if (m) map.setLayoutProperty(l.id, 'visibility', an(m) ? 'visible' : 'none');
    }
  }

  function kreisDaten() {
    return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [geo.kreisRing(state.lat, state.lon, state.r)] } };
  }

  function baueKarte() {
    karte = erstelleKarte({
      container: mapEl, center: [state.lon, state.lat], zoom: passZoom(), projektion: state.globus ? 'globe' : 'mercator',
      onStil: () => { ebenen(); zeichne(); },
    });
    map = karte.map;
    map.setPadding(kartenRand(mapEl)); // Mittelpunkt in den sichtbaren Teil der Karte rücken
    mitte = new maplibregl.Marker({ element: h('div', { class: 'griff griff-mitte', title: 'Mittelpunkt verschieben' }), draggable: true })
      .setLngLat([state.lon, state.lat]).addTo(map);
    griff = new maplibregl.Marker({ element: h('div', { class: 'griff griff-radius', title: 'Radius ziehen' }, h('span', {})), draggable: true })
      .setLngLat(geo.ziel(state.lat, state.lon, state.r, 90)).addTo(map);

    mitte.on('drag', () => {
      const p = mitte.getLngLat();
      state.lat = begrenze(p.lat, -LAT_MAX, LAT_MAX, state.lat);
      state.lon = geo.wrapLon(p.lng);
      state.name = '';
      state.ortEinw = 0;
      aktualisiere({ ziehen: 'mitte' });
    });
    mitte.on('dragend', () => aktualisiere({}));
    griff.on('drag', () => {
      const p = griff.getLngLat();
      state.r = rundeRadius(geo.haversine(state.lat, state.lon, p.lat, p.lng));
      aktualisiere({ ziehen: 'griff' });
    });
    griff.on('dragend', () => aktualisiere({}));
    map.on('click', (e) => setzeOrt(e.lngLat.lat, e.lngLat.lng, '', false));
  }

  /** Zoomstufe, bei der der Kreis gut in die Kartenfläche passt (gilt für Globus und flache Karte). */
  function passZoom() {
    const flaeche = freieFlaeche(mapEl);
    const platz = 0.78 * Math.min(flaeche.breite, flaeche.hoehe);
    const kmJePixelBeiZoom0 = (40075 * Math.cos((state.lat * Math.PI) / 180)) / 512;
    return Math.max(0.5, Math.min(13, Math.log2((platz * kmJePixelBeiZoom0) / (2 * state.r))));
  }

  function passeEin(animiert) {
    if (!map) return;
    const ziel = { center: [state.lon, state.lat], zoom: passZoom(), padding: kartenRand(mapEl) };
    if (animiert) map.easeTo({ ...ziel, duration: 700 });
    else map.jumpTo(ziel);
  }

  function zeichne(ziehen) {
    if (!karteBereit) return;
    map.getSource('kreis')?.setData(kreisDaten());
    if (ziehen !== 'mitte') mitte.setLngLat([state.lon, state.lat]);
    if (ziehen !== 'griff') griff.setLngLat(geo.ziel(state.lat, state.lon, state.r, 90));
  }

  // ---------- Bild zum Teilen ----------
  /** Kopiert den aktuellen Karteninhalt. Der WebGL-Puffer ist nur während eines Render-Durchlaufs lesbar. */
  function kartenBild() {
    return new Promise((resolve) => {
      if (!map || !karteBereit) return resolve(null);
      map.once('render', () => {
        const quelle = map.getCanvas();
        const kopie = document.createElement('canvas');
        kopie.width = quelle.width;
        kopie.height = quelle.height;
        kopie.getContext('2d').drawImage(quelle, 0, 0);
        resolve(kopie);
      });
      map.triggerRepaint();
    });
  }

  async function teileBild() {
    if (!state.ergebnis) return;
    const B = 1200;
    const H = 630;
    const c = mapColors();
    const cv = document.createElement('canvas');
    cv.width = B;
    cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = c.surface;
    ctx.fillRect(0, 0, B, H);

    // rechts: quadratischer Kartenausschnitt um die Mitte des sichtbaren Kartenteils
    const bild = await kartenBild();
    const kx = B - H;
    if (bild) {
      const verdeckt = kartenRand(mapEl);
      const dichte = bild.height / mapEl.clientHeight;
      const hoehe = bild.height - (verdeckt.top + verdeckt.bottom) * dichte;
      const seite = Math.min(bild.width, hoehe);
      ctx.drawImage(bild, (bild.width - seite) / 2, verdeckt.top * dichte + (hoehe - seite) / 2, seite, seite, kx, 0, H, H);
    } else {
      ctx.fillStyle = c.ocean;
      ctx.fillRect(kx, 0, H, H);
    }

    // links: Text
    const schrift = getComputedStyle(document.body).fontFamily;
    const rand = 56;
    const breite = kx - 2 * rand;
    const umbruch = (text, x, y, zeile, max = 6) => {
      let aktuell = '';
      let n = 0;
      for (const wort of text.split(' ')) {
        const probe = aktuell ? `${aktuell} ${wort}` : wort;
        if (ctx.measureText(probe).width > breite && aktuell) {
          ctx.fillText(aktuell, x, y + n * zeile);
          aktuell = wort;
          if (++n >= max) return y + n * zeile;
        } else {
          aktuell = probe;
        }
      }
      ctx.fillText(aktuell, x, y + n * zeile);
      return y + (n + 1) * zeile;
    };
    ctx.textBaseline = 'top';
    ctx.fillStyle = c.ink2;
    ctx.font = `600 22px ${schrift}`;
    ctx.fillText('PERIPLUS', rand, 52);

    ctx.fillStyle = c.breite;
    const zahlText = zahl.textContent;
    let groesse = 104;
    do { ctx.font = `750 ${groesse}px ${schrift}`; groesse -= 4; } while (ctx.measureText(zahlText).width > breite && groesse > 40);
    ctx.fillText(zahlText, rand - 4, 112);

    ctx.fillStyle = c.ink;
    ctx.font = `400 30px ${schrift}`;
    const zahlText2 = document.querySelector('.zahl-text').textContent;
    let y = umbruch(zahlText2, rand, 240, 40, 3);

    const haupt = vergleiche.querySelector('.fakt-haupt p')?.textContent;
    const erster = haupt ? [null, haupt] : null;
    if (erster) {
      ctx.font = `650 34px ${schrift}`;
      umbruch(erster[1], rand, y + 26, 44, 4);
    }

    ctx.fillStyle = c.ink2;
    ctx.font = `400 15px ${schrift}`;
    ctx.fillText('Einwohner: Zensus 2022 (Statistische Ämter des Bundes und der Länder, dl-de/by-2-0),', rand, H - 62);
    ctx.fillText('Eurostat Census 2021, GHSL 2025 (JRC) · Karte: © OpenStreetMap-Mitwirkende', rand, H - 40);

    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    const datei = new File([blob], 'periplus-umkreis.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [datei] })) {
      try {
        await navigator.share({ files: [datei], title: 'Periplus', url: location.href });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return; // Teilen-Dialog geschlossen
      }
    }
    const a = h('a', { href: URL.createObjectURL(blob), download: datei.name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Bild gespeichert');
  }

  // ---------- alles zusammen ----------
  function aktualisiere({ einpassen, ziehen, ohneAbfrage }) {
    if (destroyed) return;
    reglerWert.textContent = fmtRadius(state.r);
    if (document.activeElement !== regler || einpassen) regler.value = kmZuRegler(state.r);
    for (const b of schnell.children) b.setAttribute('aria-pressed', String(+b.dataset.km === state.r));
    if (!ziehen) {
      setParams({
        lat: state.lat.toFixed(4), lon: state.lon.toFixed(4), r: state.r, name: state.name, ew: state.ortEinw || '',
        m: state.metrik === 'einwohner' ? '' : state.metrik, dichte: state.ebene.einwohner ? '1' : '', ansicht: state.globus ? '' : 'karte',
      });
    }
    zeichne(ziehen);
    if (einpassen) passeEin(true);
    if (!ohneAbfrage) frage();
  }

  ladeDaten()
    .then((geladen) => { d = geladen; zeigeEbenen(); if (state.ergebnis) zeigeErgebnis(state.ergebnis); })
    .catch((err) => console.error(err));
  try {
    baueKarte();
  } catch (err) {
    console.error(err);
    mapEl.replaceChildren(h('p', { class: 'karten-fehler' }, 'Die Karte konnte nicht geladen werden. Wurde pipeline/30_basiskarte.py ausgeführt?'));
  }
  aktualisiere({});
  const abmelden = beiLayoutwechsel(() => { map?.resize(); passeEin(false); });

  return {
    onTheme() { karteBereit = false; karte?.wechsleTheme(); },
    destroy() {
      destroyed = true;
      abmelden();
      cancelAnimationFrame(animation);
      mitte?.remove();
      griff?.remove();
      gipfelMarke?.remove();
      quellenKarte.remove();
      map?.remove();
    },
  };
}

function begrenze(v, lo, hi, ersatz) {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : ersatz;
}

// ---------- Vergleiche ----------

/**
 * Wählt zu einem Ergebnis passende Vergleichssätze aus der gepflegten Liste.
 * erg = { einwohner, quellen: { zensus, eurostat, ghsl } }; inDeutschland: Kreis liegt ganz im Land.
 */
export function baueVergleiche(erg, radiusKm, v, inDeutschland) {
  const n = erg.einwohner;
  const ausland = n - erg.quellen.zensus;
  const saetze = [];
  if (n === 0) return [['Stille', 'In diesem Kreis wohnt nach den Daten niemand.']];

  const satz = (o) => {
    const q = n / o.n;
    const wert = `(${fmtPop(o.n)})`;
    if (Math.abs(q - 1) <= 0.04) return `Das sind ziemlich genau so viele Menschen wie ${o.wo} ${wert}.`;
    if (q < 1.8) return `Das sind mehr Menschen als ${o.wo} ${wert}.`;
    return `Das sind ${q < 9.5 ? fmt1(q) : fmtInt(q)}-mal so viele Menschen wie ${o.wo} ${wert}.`;
  };
  /** Nächstkleinerer Eintrag – oder ein fast gleich großer, falls es einen gibt. */
  const passend = (liste) => {
    const gleich = liste.filter((o) => Math.abs(n / o.n - 1) <= 0.04).sort((a, b) => Math.abs(n - a.n) - Math.abs(n - b.n))[0];
    return gleich ?? liste.filter((o) => o.n <= n).sort((a, b) => b.n - a.n)[0];
  };

  const land = passend(v.orte.filter((o) => o.art === 'land'));
  const inland = passend(v.orte.filter((o) => o.art !== 'land'));
  if (land) saetze.push(['Zum Staunen', satz(land)]);
  if (inland) saetze.push([land ? 'Näher dran' : 'Zum Vergleich', land ? satz(inland).replace(/^Das sind (.)/, (_, b) => b.toUpperCase()) : satz(inland)]);

  const platz = [...v.plaetze].sort((a, b) => a.n - b.n);
  const fasst = platz.find((p) => p.n >= n);
  if (!land && !inland && fasst) {
    saetze.push(['Zum Vergleich', `Alle zusammen hätten Platz in ${fasst.akk.replace(/^einen /, 'einem ').replace(/^den /, 'dem ').replace(/^die /, 'der ')} (${fmtInt(fasst.n)} Plätze).`]);
  } else {
    const gross = platz[platz.length - 1];
    const mal = n / gross.n;
    if (mal >= 2) saetze.push(['Volles Haus', `Mit ihnen ließe sich ${gross.akk} ${fmtInt(Math.round(mal))}-mal füllen.`]);
  }

  const prozent = (anteil) => (anteil >= 10 ? `rund ${fmtInt(anteil)} %` : `${fmt1(anteil)} %`);
  if (ausland === 0) {
    const anteil = (100 * n) / v.deutschland.einwohner;
    if (anteil >= 0.5) saetze.push(['Anteil', `Hier ${anteil >= 10 ? 'leben' : 'lebt'} ${prozent(anteil)} aller Menschen in Deutschland.`]);
  } else if (erg.quellen.ghsl === 0) {
    const anteil = (100 * n) / v.eu.einwohner;
    if (anteil >= 0.5) saetze.push(['Anteil', `Das entspricht ${prozent(anteil)} der Bevölkerung der EU (${fmtPop(v.eu.einwohner)}).`]);
  } else {
    const anteil = (100 * n) / v.welt.einwohner;
    if (anteil >= 0.1) saetze.push(['Anteil', `Das ${anteil >= 50 ? 'ist mehr als die Hälfte' : `sind ${prozent(anteil)}`} der Weltbevölkerung (${fmtPop(v.welt.einwohner)}).`]);
  }

  if (inDeutschland && ausland === 0) {
    const dichte = n / (Math.PI * radiusKm * radiusKm);
    const schnitt = v.deutschland.einwohner / v.deutschland.flaeche_km2;
    const q = dichte / schnitt;
    const text = q >= 1.5
      ? `Mit ${fmtInt(dichte)} Menschen je km² ist es hier ${q < 9.5 ? fmt1(q) : fmtInt(q)}-mal so dicht besiedelt wie Deutschland im Schnitt (${fmtInt(schnitt)}).`
      : q <= 0.67
        ? `Mit ${dichte < 10 ? fmt1(dichte) : fmtInt(dichte)} Menschen je km² ist es hier ${q <= 0.33 ? 'viel leerer als in Deutschland' : 'dünner besiedelt als Deutschland'} im Schnitt (${fmtInt(schnitt)}).`
        : `Mit ${fmtInt(dichte)} Menschen je km² liegt die Gegend nah am deutschen Durchschnitt (${fmtInt(schnitt)}).`;
    saetze.push(['Dichte', text]);
  }
  return saetze;
}

/** Sätze zu einer Streckenlänge (Gleise oder Flüsse) im Kreis. */
function baueStrecken(km, radiusKm, metrik, inDeutschland, gesamtKm) {
  const saetze = [];
  if (km < 0.5) return [[metrik === 'schienen' ? 'Kein Gleis' : 'Kein Fluss', 'Im Kreis liegt davon nichts – oder er liegt außerhalb Deutschlands, wo diese Daten fehlen.']];
  if (km >= 40075) saetze.push(['Zum Staunen', `Aneinandergelegt reicht das ${fmt1(km / 40075)}-mal um die Erde.`]);
  else if (km >= 1752) saetze.push(['Zum Staunen', `Aneinandergelegt ist das ${fmt1(km / 876)}-mal die Strecke von Flensburg bis Oberstdorf (876 km Luftlinie).`]);
  else if (km >= 85) saetze.push(['Zum Vergleich', `Aneinandergelegt ist das so lang wie ${fmtInt(km / 42.195)} Marathonläufe.`]);
  else saetze.push(['Zum Vergleich', `Zu Fuß wäre man dafür etwa ${fmtInt(Math.max(1, km / 5))} Stunden unterwegs.`]);
  if (inDeutschland && gesamtKm) {
    const je100 = (100 * km) / (Math.PI * radiusKm * radiusKm);
    const schnitt = (100 * gesamtKm) / 357600; // Fläche Deutschlands in km²
    saetze.push(['Dichte', `Das sind ${fmt1(je100)} km je 100 km². Im deutschen Durchschnitt sind es ${fmt1(schnitt)}.`]);
  }
  saetze.push(['Was zählt', metrik === 'schienen'
    ? 'Gezählt wird jedes Gleis einzeln, ohne Rangier- und Abstellgleise. Eine zweigleisige Strecke zählt also doppelt.'
    : 'Gezählt werden Flüsse und Kanäle, keine Bäche.']);
  saetze.push(['Abdeckung', 'Diese Zahl gibt es nur für Deutschland. Reicht der Kreis über die Grenze, fehlt der Teil dahinter.']);
  return saetze;
}

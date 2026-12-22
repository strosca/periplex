// Ansicht „Was liegt auf deiner Linie?“
import * as geo from '../geo.js';
import { erstelleSuche, filtere } from '../suche.js';
import { ladeOrte, sucheOrte } from '../orte.js';
import { TILES } from '../basemap.js';
import { h, faktenBlock, fmtInt, fmtKm, fmtPop, fmtLat, fmtLon, fmtDauer, norm, toast, loadJSON, mapColors, kartenRand, freieFlaeche, zeigeKarte, beiLayoutwechsel } from '../ui.js';

const BAND_KM = 50;        // so nah an der Linie gilt eine Stadt als „auf der Linie“
const NAH_KM = 150;        // Städte direkt am Ausgangspunkt sind keine Überraschung
const FERN_KM = 1500;      // ab hier taugt eine Stadt als Aha-Vergleich
const START = { lat: 52.52, lon: 13.405, name: 'Berlin' };
const TABS = [['breite', 'Breitengrad'], ['laenge', 'Längengrad'], ['antipode', 'Antipode']];

let daten; // einmal geladen, für alle Aufrufe
function ladeDaten() {
  daten ??= Promise.all([
    loadJSON('data/welt-laender.json'),
    loadJSON('data/welt-meere.json'),
    loadJSON('data/welt-staedte.json'),
    loadJSON('inhalt/fakten.json'),
  ]).then(([laender, meere, staedte, fakten]) => ({
    laenderFC: laender,
    laender: geo.prepare(laender),
    meere: geo.prepare(meere),
    staedte: staedte.map(([name, land, lat, lon, pop]) => ({ name, land, zusatz: land, lat, lon, pop, key: norm(name) })),
    fakten,
  }));
  return daten;
}

export function mountLinie({ panel, mapEl, params, setParams, info }) {
  const state = {
    lat: clamp(parseFloat(params.get('lat')), -85, 85, START.lat),
    lon: clamp(parseFloat(params.get('lon')), -180, 180, START.lon),
    name: params.get('name') || (params.has('lat') ? '' : START.name),
    tab: TABS.some(([id]) => id === params.get('tab')) ? params.get('tab') : 'breite',
  };
  let d = null;
  let map = null;
  let destroyed = false;
  let karteBereit = false;
  const faktenZustand = { offen: false };
  const markers = [];
  const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'tip', offset: 10 });

  // ---------- Panel-Gerüst ----------
  const suche = erstelleSuche({
    placeholder: 'Ort suchen, z. B. Köln',
    finde,
    onWahl: (s) => setzeOrt(s.lat, s.lon, s.name),
  });
  const ortBox = h('div', { class: 'ort' });
  const tabBar = h('div', { class: 'tabs', role: 'tablist', 'data-details': true },
    TABS.map(([id, label]) => h('button', {
      type: 'button', role: 'tab', 'data-tab': id, class: `tab tab-${id}`,
      onclick: () => { state.tab = id; update(true); },
    }, label)));
  const inhalt = h('div', { class: 'inhalt' }, h('p', { class: 'muted' }, 'Lade Weltdaten …'));

  panel.replaceChildren(
    h('div', { class: 'panel-inner' },
      h('h1', {}, 'Was liegt auf deiner Linie?'),
      h('p', { class: 'lead' }, 'Wähle einen Ort und reise einmal um die Welt – immer geradeaus.'),
      h('div', { class: 'search' },
        suche,
        h('button', { type: 'button', class: 'btn btn-quiet', title: 'Meinen Standort verwenden', onclick: standort },
          icon('M12 2v3m0 14v3M2 12h3m14 0h3M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z'), h('span', {}, 'Standort'))),
      h('p', { class: 'hint' }, 'Oder einfach auf den Globus tippen.'),
      ortBox, tabBar, inhalt),
  );

  function standort() {
    if (!navigator.geolocation) return toast('Dein Browser gibt keinen Standort frei');
    navigator.geolocation.getCurrentPosition(
      (pos) => setzeOrt(pos.coords.latitude, pos.coords.longitude, ''),
      () => toast('Standort nicht verfügbar'),
      { maximumAge: 600000, timeout: 10000 },
    );
  }

  function setzeOrt(lat, lon, name) {
    state.lat = clamp(lat, -85, 85, START.lat);
    state.lon = geo.wrapLon(lon);
    state.name = name;
    zeigeKarte();
    update(true);
  }

  // Deutsche Orte aus OSM, ergänzt um Weltstädte. Die Ortsliste wird erst beim Tippen geladen.
  let orte = null;
  function finde(q) {
    if (!d) return [];
    if (!orte) ladeOrte().then((o) => { orte = o; }).catch(() => {});
    const welt = filtere(d.staedte, norm(q), 5).filter((s) => s.land !== 'Deutschland' || !orte);
    const de = orte ? sucheOrte(orte, q, 8) : [];
    const staedte = de.filter((o) => o.art <= 1);
    const rest = de.filter((o) => o.art > 1);
    return [...staedte, ...welt, ...rest].slice(0, 8);
  }

  // ---------- Berechnung ----------
  function ortsName() {
    if (state.name) return state.name;
    let best = null;
    let bestKm = 25;
    for (const s of d.staedte) {
      if (Math.abs(s.lat - state.lat) > 0.5) continue;
      const km = geo.haversine(state.lat, state.lon, s.lat, s.lon);
      if (km < bestKm) { best = s; bestKm = km; }
    }
    if (best) return `Nähe ${best.name}`;
    const land = geo.featureAt(d.laender, state.lon, state.lat);
    if (land) return land.properties.name;
    return geo.featureAt(d.meere, state.lon, state.lat)?.properties.name ?? 'Gewählter Punkt';
  }

  function staedteAufBreite() {
    const out = [];
    for (const s of d.staedte) {
      const versatz = (s.lat - state.lat) * geo.KM_PER_DEG; // + = nördlich der Linie
      if (Math.abs(versatz) > BAND_KM) continue;
      const dist = geo.haversine(state.lat, state.lon, s.lat, s.lon);
      if (dist < NAH_KM) continue;
      out.push({ ...s, dist, t: geo.mod(s.lon - state.lon, 360), versatzText: `${Math.round(Math.abs(versatz))}\u00a0km ${versatz >= 0 ? 'nördlicher' : 'südlicher'}` });
    }
    return out;
  }

  function staedteAufLaenge() {
    const out = [];
    for (const s of d.staedte) {
      const versatz = geo.wrapLon(s.lon - state.lon) * geo.KM_PER_DEG * Math.cos((s.lat * Math.PI) / 180); // + = östlich
      if (Math.abs(versatz) > BAND_KM) continue;
      const dist = geo.haversine(state.lat, state.lon, s.lat, s.lon);
      if (dist < NAH_KM) continue;
      out.push({ ...s, dist, t: 90 - s.lat, versatzText: `${Math.round(Math.abs(versatz))}\u00a0km ${versatz >= 0 ? 'östlicher' : 'westlicher'}` });
    }
    return out;
  }

  /** Die größten Städte der Liste, sortiert in Reiserichtung. */
  const auswahl = (liste, n = 12) => liste.sort((a, b) => b.pop - a.pop).slice(0, n).sort((a, b) => a.t - b.t);
  const zwilling = (liste) => liste.filter((s) => s.dist > FERN_KM).sort((a, b) => b.pop - a.pop)[0];

  // ---------- Darstellung ----------
  function update(fliegen) {
    if (!d || destroyed) return;
    setParams({ lat: state.lat.toFixed(3), lon: state.lon.toFixed(3), name: state.name, tab: state.tab });
    const name = ortsName();
    ortBox.replaceChildren(
      h('div', {},
        h('div', { class: 'ort-name' }, name),
        h('div', { class: 'ort-koord' }, `${fmtLat(state.lat)} · ${fmtLon(state.lon)}`)),
    );
    info.zeige({ wert: name, text: `${fmtLat(state.lat)} · ${fmtLon(state.lon)}`, farbe: state.tab === 'laenge' ? 'var(--c-laenge)' : state.tab === 'antipode' ? 'var(--ink)' : '' });
    for (const b of tabBar.children) b.setAttribute('aria-selected', String(b.dataset.tab === state.tab));
    panel.dataset.tab = state.tab;

    let karte;
    if (state.tab === 'breite') karte = zeigeBreite(name);
    else if (state.tab === 'laenge') karte = zeigeLaenge(name);
    else karte = zeigeAntipode(name);
    zeichne(karte, fliegen);
  }

  function zeigeBreite(name) {
    const profil = geo.profileParallel(d.laender, d.meere, state.lat, state.lon);
    const alle = staedteAufBreite();
    const zw = zwilling(alle);
    const liste = auswahl(alle);
    const fakten = [];
    if (zw) fakten.push(['Gleiche Höhe', `${zw.name} (${zw.land}) liegt fast genau auf derselben Höhe wie ${kurz(name)} – nur ${zw.versatzText}.`]);
    fakten.push(['Einmal rundherum', `Dieser Breitenkreis ist ${fmtKm(profil.totalKm)} lang, durchquert ${profil.laender.length} ${profil.laender.length === 1 ? 'Land' : 'Länder'} und verläuft zu ${Math.round(profil.wasserAnteil * 100)} % über Wasser.`]);
    const kuratiert = d.fakten.breite
      .filter((f) => state.lat >= f.min && state.lat <= f.max)
      .sort((a, b) => b.gewicht - a.gewicht)
      .slice(0, 2);
    for (const f of kuratiert) fakten.push(['Gut zu wissen', f.text]);
    const v = 1670 * Math.cos((state.lat * Math.PI) / 180);
    fakten.push(['Karussell', `Hier dreht dich die Erde mit rund ${fmtInt(Math.round(v / 10) * 10)} km/h nach Osten. Am Äquator wären es 1.670 km/h.`]);
    const hemi = state.lat >= 0 ? 1 : -1;
    const lang = geo.dayLength(state.lat, 23.44 * hemi);
    const kurzTag = geo.dayLength(state.lat, -23.44 * hemi);
    if (lang < 24 && kurzTag > 0) {
      fakten.push(['Licht', `Auf dieser Höhe dauert der längste Tag des Jahres etwa ${fmtDauer(lang)}, der kürzeste ${fmtDauer(kurzTag)}.`]);
    } else {
      fakten.push(['Licht', 'Auf dieser Höhe geht die Sonne im Sommer zeitweise gar nicht unter – und im Winter nicht auf.']);
    }

    inhalt.replaceChildren(
      faktenListe(fakten),
      abschnitt(`Entlang ${fmtLat(state.lat)}`, 'Einmal nach Osten um die Welt'),
      streifen(profil),
      route(profil, 'Start', 'Wieder am Start'),
      liste.length ? abschnitt('Städte auf dieser Höhe', `höchstens ${BAND_KM} km neben der Linie, von West nach Ost ab ${kurz(name)}`) : null,
      staedteListe(liste),
    );
    return { profil, staedte: liste, alle, fokus: [state.lon, state.lat + (state.lat >= 0 ? 1 : -1) * Math.min(14, 80 - Math.abs(state.lat))] };
  }

  function zeigeLaenge(name) {
    const profil = geo.profileMeridian(d.laender, d.meere, state.lon);
    const alle = staedteAufLaenge();
    const zw = zwilling(alle);
    const liste = auswahl(alle);
    const fakten = [];
    if (zw) fakten.push(['Gleiche Linie', `${zw.name} (${zw.land}) liegt fast genau ${zw.lat > state.lat ? 'nördlich' : 'südlich'} von ${kurz(name)} – ${fmtKm(zw.dist)} entfernt und nur ${zw.versatzText}.`]);
    const ohneAntarktis = profil.laender.filter((l) => l !== 'Antarktika' && l !== 'Antarktis');
    if (ohneAntarktis.length >= 2) {
      fakten.push(['Von Pol zu Pol', `Dieser Längengrad durchquert ${ohneAntarktis.length} Länder – von ${ohneAntarktis[0]} im Norden bis ${ohneAntarktis[ohneAntarktis.length - 1]} im Süden – und verläuft zu ${Math.round(profil.wasserAnteil * 100)} % über Wasser.`]);
    } else {
      fakten.push(['Von Pol zu Pol', `Dieser Längengrad verläuft zu ${Math.round(profil.wasserAnteil * 100)} % über Wasser.`]);
    }
    if (geo.featureAt(d.laender, state.lon, state.lat)?.properties.a3 === 'DEU') {
      const min = Math.round((15 - state.lon) * 4);
      if (Math.abs(min) >= 2) {
        fakten.push(['Sonnenzeit', `Unsere Uhrzeit richtet sich nach dem 15. Längengrad (Görlitz). Hier erreicht die Sonne ihren höchsten Stand ${Math.abs(min)} Minuten ${min > 0 ? 'später' : 'früher'} als dort.`]);
      } else {
        fakten.push(['Sonnenzeit', 'Unsere Uhrzeit richtet sich nach dem 15. Längengrad – und du stehst fast genau darauf. Sonnenzeit und Uhrzeit passen hier am besten zusammen.']);
      }
    }
    fakten.push(['Gleicher Mittag', 'Überall auf dieser Linie steht die Sonne im selben Moment am höchsten – egal, welche Uhrzeit dort gerade gilt.']);

    inhalt.replaceChildren(
      faktenListe(fakten),
      abschnitt(`Entlang ${fmtLon(state.lon)}`, 'Vom Nordpol zum Südpol'),
      streifen(profil),
      route(profil, 'Nordpol', 'Südpol'),
      liste.length ? abschnitt('Städte auf dieser Linie', `höchstens ${BAND_KM} km daneben, von Nord nach Süd`) : null,
      staedteListe(liste),
    );
    return { profil, staedte: liste, alle, fokus: [state.lon, Math.max(-50, Math.min(50, state.lat - 25))] };
  }

  function zeigeAntipode(name) {
    const a = geo.antipode(state.lat, state.lon);
    const land = geo.featureAt(d.laender, a.lon, a.lat);
    const meer = land ? null : geo.featureAt(d.meere, a.lon, a.lat);
    let naechste = null;
    for (const s of d.staedte) {
      const km = geo.haversine(a.lat, a.lon, s.lat, s.lon);
      if (!naechste || km < naechste.km) naechste = { ...s, km };
    }
    const wo = land ? `in ${land.properties.name}` : `im Wasser: ${meer?.properties.name ?? 'offenes Meer'}`;
    const fakten = [
      ['Genau gegenüber', `Wer von ${kurz(name)} aus einen Tunnel durch den Erdmittelpunkt gräbt, kommt bei ${fmtLat(a.lat)}, ${fmtLon(a.lon)} wieder heraus – ${wo}.`],
    ];
    if (naechste) {
      const r = geo.richtung(geo.bearing(naechste.lat, naechste.lon, a.lat, a.lon));
      fakten.push(['Nächster Ort', naechste.km < 30
        ? `Der Punkt liegt bei ${naechste.name} (${naechste.land}).`
        : `Die nächste größere Stadt ist ${naechste.name} (${naechste.land}). Der Punkt liegt ${fmtKm(naechste.km)} ${r} davon.`]);
    }
    fakten.push(['Verkehrte Welt', 'Dort ist alles umgekehrt: Wenn bei dir Mittag ist, ist dort Mitternacht, und auf deinen Sommer fällt dort der Winter.']);
    fakten.push(['Seltenes Glück', land
      ? 'Land gegenüber von Land ist die Ausnahme: Das gilt nur für rund 4 % der Erdoberfläche.'
      : 'Im Wasser zu landen ist der Normalfall: Nur rund 4 % der Erdoberfläche sind Land, dem auf der anderen Seite ebenfalls Land gegenüberliegt.']);
    inhalt.replaceChildren(faktenListe(fakten));
    return { antipode: a, staedte: naechste && naechste.km < 4000 ? [naechste] : [], alle: [], fokus: [a.lon, a.lat] };
  }

  // ---------- Bausteine ----------
  const kurz = (name) => name.replace(/^Nähe /, '');
  const abschnitt = (titel, unter) => h('div', { class: 'abschnitt' }, h('h2', {}, titel), unter ? h('p', { class: 'muted' }, unter) : null);

  const faktenListe = (fakten) => faktenBlock(fakten, faktenZustand, 'Weitere Fakten');

  /** Maßstäblicher Streifen Land/Wasser entlang der Linie. */
  function streifen(profil) {
    return h('div', { class: 'streifen', role: 'img', 'aria-label': `Land und Wasser entlang der Linie, ${Math.round(profil.wasserAnteil * 100)} % Wasser` },
      profil.segments.map((s) => h('span', {
        class: s.type, style: `flex-grow:${(s.b - s.a).toFixed(3)}`, title: `${s.name} · ${fmtKm(s.km)}`,
      })));
  }

  function route(profil, start, ziel) {
    return h('ol', { class: 'route' },
      h('li', { class: 'route-ende' }, start),
      profil.segments.map((s) => h('li', { class: s.type },
        h('span', { class: 'route-name' }, s.name), h('span', { class: 'route-km' }, fmtKm(s.km)))),
      h('li', { class: 'route-ende' }, ziel));
  }

  function staedteListe(liste) {
    if (!liste.length) return null;
    return h('ul', { class: 'staedte' }, liste.map((s) => h('li', {},
      h('button', { type: 'button', onclick: () => { zeigeKarte(); map?.flyTo({ center: [s.lon, s.lat], zoom: 5 }); } },
        h('span', { class: 'stadt-name' }, s.name, h('span', { class: 'muted' }, ` · ${s.land}`)),
        h('span', { class: 'stadt-info' }, `${fmtPop(s.pop)} Einw. · ${s.versatzText}`)))));
  }

  function icon(path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', path);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.7');
    p.setAttribute('stroke-linecap', 'round');
    svg.append(p);
    return svg;
  }

  // ---------- Karte ----------
  function baueKarte() {
    const c = mapColors();
    map = new maplibregl.Map({
      container: mapEl,
      style: {
        version: 8,
        projection: { type: 'globe' },
        glyphs: `${TILES}fonts/{fontstack}/{range}.pbf`,
        sources: {
          laender: { type: 'geojson', data: d.laenderFC, attribution: 'Natural Earth' },
          linien: { type: 'geojson', data: leer() },
          staedte: { type: 'geojson', data: leer() },
          welt: { type: 'geojson', data: weltStaedte() },
        },
        layers: [
          { id: 'meer', type: 'background', paint: { 'background-color': c.ocean } },
          { id: 'land', type: 'fill', source: 'laender', paint: { 'fill-color': c.land } },
          { id: 'land-aktiv', type: 'fill', source: 'laender', filter: ['in', ['get', 'a3'], ['literal', []]], paint: { 'fill-color': c.breite, 'fill-opacity': 0.22 } },
          { id: 'grenzen', type: 'line', source: 'laender', paint: { 'line-color': c.border, 'line-width': 0.6 } },
          { id: 'linie-passiv', type: 'line', source: 'linien', filter: ['==', ['get', 'aktiv'], false], paint: { 'line-color': ['get', 'farbe'], 'line-width': 1.2, 'line-opacity': 0.45, 'line-dasharray': [2, 2] } },
          { id: 'linie-aktiv', type: 'line', source: 'linien', filter: ['==', ['get', 'aktiv'], true], layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'farbe'], 'line-width': 2.6 } },
          // übrige Städte der Welt: erst beim Hineinzoomen, zur Orientierung
          { id: 'welt-punkte', type: 'circle', source: 'welt', minzoom: 3, paint: { 'circle-radius': 2, 'circle-color': c.ink2, 'circle-opacity': 0.6 } },
          {
            id: 'welt-namen', type: 'symbol', source: 'welt', minzoom: 3.5,
            layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'left', 'text-offset': [0.6, 0], 'symbol-sort-key': ['-', ['get', 'pop']] },
            paint: { 'text-color': c.ink2, 'text-halo-color': c.land, 'text-halo-width': 1.2 },
          },
          // Städte auf der Linie: alle als Punkt, Namen je nach Platz – größte zuerst
          {
            id: 'staedte', type: 'circle', source: 'staedte',
            paint: {
              'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, ['case', ['>=', ['get', 'pop'], 1000000], 4, 2.2], 5, ['case', ['>=', ['get', 'pop'], 1000000], 6, 4]],
              'circle-color': c.surface, 'circle-stroke-color': c.ink, 'circle-stroke-width': 1.2,
            },
          },
          {
            id: 'staedte-namen', type: 'symbol', source: 'staedte',
            layout: {
              'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 1, 11.5, 5, 13.5],
              'text-anchor': 'left', 'text-offset': [0.7, 0], 'text-padding': 4, 'symbol-sort-key': ['-', ['get', 'pop']],
            },
            paint: { 'text-color': c.ink, 'text-halo-color': c.surface, 'text-halo-width': 1.6 },
          },
        ],
      },
      center: [state.lon, state.lat],
      zoom: globusZoom(state.lat),
      minZoom: -1,
      maxZoom: 8.5,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.setPadding(kartenRand(mapEl)); // Globus in den sichtbaren Teil der Karte rücken
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    map.on('click', (e) => setzeOrt(e.lngLat.lat, e.lngLat.lng, ''));
    map.on('mousemove', 'staedte', (e) => {
      const p = e.features[0].properties;
      map.getCanvas().style.cursor = 'pointer';
      tip.setLngLat(e.features[0].geometry.coordinates).setText(`${p.name} · ${p.land}`).addTo(map);
    });
    map.on('mouseleave', 'staedte', () => { map.getCanvas().style.cursor = ''; tip.remove(); });
    return new Promise((resolve) => map.once('load', resolve));
  }

  const leer = () => ({ type: 'FeatureCollection', features: [] });
  const punkt = (s) => ({ type: 'Feature', properties: { name: s.name, land: s.land, pop: s.pop }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });
  const weltStaedte = () => ({ type: 'FeatureCollection', features: d.staedte.map(punkt) });

  /**
   * Zoomstufe, bei der der ganze Globus in die Kartenfläche passt. MapLibre vergrößert
   * den Globus mit der Breite des Mittelpunkts; die Formel gleicht das aus (empirisch
   * bestimmt: 417 px Durchmesser bei Zoom 1,6 am Äquator).
   */
  function globusZoom(lat) {
    const { breite, hoehe } = freieFlaeche(mapEl);
    const platz = 0.82 * Math.min(breite, hoehe);
    const cos = Math.cos((Math.min(75, Math.abs(lat)) * Math.PI) / 180);
    return 1.6 + Math.log2(platz / 417) + 0.85 * Math.log2(cos);
  }

  function zeichne({ profil, staedte, alle, antipode, fokus }, fliegen) {
    if (!karteBereit) return;
    const c = mapColors();
    const breiteAktiv = state.tab === 'breite';
    const laengeAktiv = state.tab === 'laenge';
    const parallele = [];
    for (let lon = -180; lon <= 180; lon += 2) parallele.push([lon, state.lat]);
    const meridian = [];
    for (let lat = 85; lat >= -85; lat -= 2.5) meridian.push([state.lon, lat]);
    map.getSource('linien').setData({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { aktiv: breiteAktiv, farbe: c.breite }, geometry: { type: 'LineString', coordinates: parallele } },
        { type: 'Feature', properties: { aktiv: laengeAktiv, farbe: c.laenge }, geometry: { type: 'LineString', coordinates: meridian } },
      ],
    });
    map.setFilter('land-aktiv', ['in', ['get', 'a3'], ['literal', profil?.a3 ?? []]]);
    map.setPaintProperty('land-aktiv', 'fill-color', laengeAktiv ? c.laenge : c.breite);

    map.getSource('staedte').setData({ type: 'FeatureCollection', features: (alle.length ? alle : staedte).map(punkt) });

    for (const m of markers.splice(0)) m.remove();
    const pin = (lon, lat, cls, text) => {
      const node = h('div', { class: `pin ${cls}` }, h('span', { class: 'pin-dot' }), text ? h('span', { class: 'pin-label' }, text) : null);
      markers.push(new maplibregl.Marker({ element: node, anchor: 'center' }).setLngLat([lon, lat]).addTo(map));
    };
    pin(state.lon, state.lat, 'pin-start', kurz(ortsName()));
    if (antipode) pin(antipode.lon, antipode.lat, 'pin-antipode', 'Antipode');

    const ziel = { center: fokus, zoom: globusZoom(fokus[1]), padding: kartenRand(mapEl) };
    if (fliegen === 'sprung') map.jumpTo(ziel);
    else if (fliegen) map.flyTo({ ...ziel, duration: 1200 });
  }

  function onTheme() {
    if (!map) return;
    const c = mapColors();
    map.setPaintProperty('meer', 'background-color', c.ocean);
    map.setPaintProperty('land', 'fill-color', c.land);
    map.setPaintProperty('grenzen', 'line-color', c.border);
    map.setPaintProperty('staedte', 'circle-color', c.surface);
    map.setPaintProperty('staedte', 'circle-stroke-color', c.ink);
    map.setPaintProperty('staedte-namen', 'text-color', c.ink);
    map.setPaintProperty('staedte-namen', 'text-halo-color', c.surface);
    map.setPaintProperty('welt-punkte', 'circle-color', c.ink2);
    map.setPaintProperty('welt-namen', 'text-color', c.ink2);
    map.setPaintProperty('welt-namen', 'text-halo-color', c.land);
    update(false);
  }

  // ---------- Start ----------
  ladeDaten()
    .then(async (geladen) => {
      if (destroyed) return;
      d = geladen;
      update(false); // Panel sofort füllen, Karte folgt
      await baueKarte();
      if (destroyed) return;
      karteBereit = true;
      update('sprung');
    })
    .catch((err) => {
      console.error(err);
      inhalt.replaceChildren(h('p', { class: 'fehler' }, 'Die Weltdaten konnten nicht geladen werden. Wurde die Datenpipeline schon ausgeführt?'));
    });

  const abmelden = beiLayoutwechsel(() => { map?.resize(); update('sprung'); });

  return {
    onTheme,
    destroy() {
      destroyed = true;
      abmelden();
      tip.remove();
      for (const m of markers.splice(0)) m.remove();
      map?.remove();
      map = null;
    },
  };
}

function clamp(v, lo, hi, fallback) {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

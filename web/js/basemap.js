// Basiskarte aus drei selbst gehosteten PMTiles-Dateien (Protomaps-Schema, OSM-Daten).
// Je weiter man hineinzoomt, desto genauer wird die Quelle – aber nur dort, wo es sie gibt:
//   welt.pmtiles         ganze Welt bis Zoom 8
//   europa.pmtiles       Europa bis Zoom 9
//   deutschland.pmtiles  Deutschland mit Umland bis Zoom 13
// Erwartet die globalen Bibliotheken maplibregl, pmtiles und basemaps aus web/vendor/.

export const TILES = new URL('tiles/', document.baseURI).href;

// `ab`: Zoomstufe, ab der die Stufe die gröbere darunter ablöst. `box`: West, Süd, Ost, Nord
// (wie AUSSCHNITTE in pipeline/30_basiskarte.py). Die Ausschnitte liegen ineinander.
const STUFEN = [
  { name: 'welt', ab: 0 },
  { name: 'europa', ab: 9, box: [-25, 33, 45, 72] },
  { name: 'deutschland', ab: 10, box: [5.5, 47.0, 15.6, 55.2] },
];

const ausserhalb = ([w, s, o, n]) => ['!', ['within', { type: 'Polygon', coordinates: [[[w, s], [o, s], [o, n], [w, n], [w, s]]] }]];

let protokoll = false;

/**
 * Übersetzt einen Filter in alter Schreibweise (["==", "kind", "x"]) in Ausdrücke
 * (["==", ["get", "kind"], "x"]). Nur so lässt er sich mit `within` kombinieren.
 * Filter, die schon Ausdrücke sind, bleiben unverändert.
 */
function modern(f) {
  if (!Array.isArray(f)) return f;
  const [op, ...rest] = f;
  if (op === 'all' || op === 'any') return [op, ...rest.map(modern)];
  if (op === 'none') return ['!', ['any', ...rest.map(modern)]];
  if (typeof rest[0] !== 'string') return f; // bereits ein Ausdruck
  const feld = rest[0] === '$type' ? ['geometry-type'] : ['get', rest[0]];
  if (op === 'has') return ['has', rest[0]];
  if (op === '!has') return ['!', ['has', rest[0]]];
  if (op === 'in') return ['in', feld, ['literal', rest.slice(1)]];
  if (op === '!in') return ['!', ['in', feld, ['literal', rest.slice(1)]]];
  return [op, feld, rest[1]];
}

/**
 * Flächen und Linien: Jede Stufe liegt über der gröberen und deckt sie in ihrem Ausschnitt ab.
 * Beschriftungen: Eine Stufe zeigt ihre Namen nur, solange die nächstfeinere noch nicht
 * übernommen hat – danach nur noch außerhalb von deren Ausschnitt. Sonst stünde jeder Name doppelt da.
 */
function ebenen(theme) {
  const flavor = basemaps.namedFlavor(theme);
  const flaechen = [];
  const schrift = [];
  STUFEN.forEach((stufe, i) => {
    const naechste = STUFEN[i + 1];
    const alle = basemaps.layers(stufe.name, flavor, { lang: 'de' }).filter((l) => i === 0 || l.type !== 'background');
    for (const l of alle) {
      const basis = { ...l, id: `${stufe.name}-${l.id}`, minzoom: Math.max(l.minzoom ?? 0, stufe.ab) };
      if (l.type !== 'symbol') {
        flaechen.push(basis);
      } else if (!naechste) {
        schrift.push(basis);
      } else {
        schrift.push({ ...basis, maxzoom: Math.min(l.maxzoom ?? 24, naechste.ab) });
        const draussen = ausserhalb(naechste.box);
        schrift.push({
          ...basis,
          id: `${basis.id}-aussen`,
          minzoom: Math.max(basis.minzoom, naechste.ab),
          filter: l.filter ? ['all', modern(l.filter), draussen] : draussen,
        });
      }
    }
  });
  return [...flaechen, ...schrift].filter((l) => (l.maxzoom ?? 24) > (l.minzoom ?? 0));
}

function stil(theme, projektion) {
  const quelle = '© <a href="https://www.openstreetmap.org/copyright" rel="noopener">OpenStreetMap</a>-Mitwirkende · <a href="https://protomaps.com" rel="noopener">Protomaps</a>';
  const sources = {};
  for (const s of STUFEN) {
    sources[s.name] = { type: 'vector', url: `pmtiles://${TILES}${s.name}.pmtiles` };
    if (s.box) sources[s.name].bounds = s.box;
  }
  sources.welt.attribution = quelle;
  return {
    version: 8,
    projection: { type: projektion },
    glyphs: `${TILES}fonts/{fontstack}/{range}.pbf`,
    sprite: `${TILES}sprites/${theme}`,
    sources,
    layers: ebenen(theme),
  };
}

const theme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

/**
 * Erstellt die Karte. `onStil` wird nach jedem Laden des Kartenstils aufgerufen
 * (auch nach einem Wechsel hell/dunkel) – dort fügt die Ansicht ihre eigenen Ebenen ein.
 * `projektion`: 'mercator' (flache Karte) oder 'globe'.
 */
/** Rasterquelle für eigene Kacheln aus der Pipeline ({kacheln, minzoom, maxzoom, bounds?}). */
export function rasterKacheln(info) {
  const url = new URL(info.kacheln, document.baseURI).href.replace(/%7B/g, '{').replace(/%7D/g, '}');
  const quelle = { type: 'raster', tiles: [url], tileSize: 256, maxzoom: info.maxzoom };
  if (info.minzoom != null) quelle.minzoom = info.minzoom;
  if (info.bounds) quelle.bounds = info.bounds;
  return quelle;
}

export function erstelleKarte({ container, center, zoom, onStil, projektion = 'mercator' }) {
  if (!protokoll) {
    maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile);
    protokoll = true;
  }
  let aktuell = projektion;
  const map = new maplibregl.Map({
    container,
    style: stil(theme(), aktuell),
    center,
    zoom,
    minZoom: 0.5,
    maxZoom: 15.5,
    attributionControl: { compact: true },
    dragRotate: false,
    pitchWithRotate: false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  window.periplusKarte = map; // für die Fehlersuche in der Browser-Konsole
  map.on('style.load', () => onStil?.(map));
  return {
    map,
    wechsleTheme() { map.setStyle(stil(theme(), aktuell)); },
    setzeProjektion(p) { aktuell = p; map.setProjection({ type: p }); },
  };
}

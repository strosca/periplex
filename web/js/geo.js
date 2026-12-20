// Geometrie-Helfer: alles in Grad (lon, lat), Entfernungen in km.

const R = 6371.0088;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export const KM_PER_DEG = (Math.PI * R) / 180; // ca. 111,2 km je Breitengrad
export const mod = (x, m) => ((x % m) + m) % m;
export const wrapLon = (lon) => mod(lon + 180, 360) - 180;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Kurswinkel von Punkt 1 nach Punkt 2, 0° = Norden, im Uhrzeigersinn. */
export function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return mod(deg(Math.atan2(y, x)), 360);
}

/** Punkt in Entfernung km und Kurswinkel (Grad) vom Ausgangspunkt. Ergebnis [lon, lat]. */
export function ziel(lat, lon, km, kurs) {
  const d = km / R;
  const p1 = rad(lat);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(rad(kurs)));
  const l2 = rad(lon) + Math.atan2(Math.sin(rad(kurs)) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [deg(l2), deg(p2)];
}

/** Geschlossener Ring [lon, lat] um einen Punkt. */
export function kreis(lat, lon, km, n = 180) {
  const ring = [];
  for (let i = 0; i <= n; i++) ring.push(ziel(lat, lon, km, (i * 360) / n));
  return ring;
}

/**
 * Kreis als Fläche für die Karte. Die Längengrade laufen ohne Sprung weiter (auch über
 * ±180° hinaus), und liegt ein Pol im Kreis, wird die Fläche über den Kartenrand geschlossen.
 */
export function kreisRing(lat, lon, km, n = 180) {
  const RAND = 85.05; // weiter reicht die Kartenprojektion nicht
  const ring = [];
  let vor = lon;
  for (let i = 0; i <= n; i++) {
    let [x, y] = ziel(lat, lon, km, (i * 360) / n);
    while (x - vor > 180) x -= 360;
    while (x - vor < -180) x += 360;
    vor = x;
    ring.push([x, Math.max(-RAND, Math.min(RAND, y))]);
  }
  if (Math.abs(ring[n][0] - ring[0][0]) > 180) {
    const pol = (90 - lat) * KM_PER_DEG < km ? RAND : -RAND;
    ring.push([ring[n][0], pol], [ring[0][0], pol], ring[0]);
  }
  return ring;
}

const RICHTUNGEN = ['nördlich', 'nordöstlich', 'östlich', 'südöstlich', 'südlich', 'südwestlich', 'westlich', 'nordwestlich'];
export const richtung = (b) => RICHTUNGEN[Math.round(b / 45) % 8];

export function antipode(lat, lon) {
  return { lat: -lat, lon: wrapLon(lon + 180) };
}

/** Tageslänge in Stunden zur Sonnenwende (deklination ±23,44°), mit Refraktion. */
export function dayLength(lat, deklination) {
  const h0 = rad(-0.833);
  const cosH = (Math.sin(h0) - Math.sin(rad(lat)) * Math.sin(rad(deklination))) / (Math.cos(rad(lat)) * Math.cos(rad(deklination)));
  if (cosH <= -1) return 24;
  if (cosH >= 1) return 0;
  return (2 * deg(Math.acos(cosH))) / 15;
}

/** Ergänzt jedes Feature um eine Bounding-Box [minLon, minLat, maxLon, maxLat]. */
export function prepare(fc) {
  for (const f of fc.features) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const poly of f.geometry.coordinates) {
      for (const [x, y] of poly[0]) {
        if (x < b[0]) b[0] = x;
        if (y < b[1]) b[1] = y;
        if (x > b[2]) b[2] = x;
        if (y > b[3]) b[3] = y;
      }
    }
    f.bbox = b;
  }
  return fc.features;
}

/**
 * Schneidet alle Flächen mit einer Koordinatenlinie.
 * fixed = 1: fester Breitengrad, Ergebnis-Intervalle in Längengraden.
 * fixed = 0: fester Längengrad, Ergebnis-Intervalle in Breitengraden.
 */
export function intervalsAt(features, fixed, value) {
  const free = 1 - fixed;
  const out = [];
  for (const f of features) {
    if (value < f.bbox[fixed] || value > f.bbox[fixed + 2]) continue;
    for (const poly of f.geometry.coordinates) {
      const xs = [];
      for (const ring of poly) {
        for (let i = 0; i < ring.length - 1; i++) {
          const a = ring[i];
          const b = ring[i + 1];
          if (a[fixed] > value !== b[fixed] > value) {
            xs.push(a[free] + ((value - a[fixed]) / (b[fixed] - a[fixed])) * (b[free] - a[free]));
          }
        }
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        out.push({ name: f.properties.name, a3: f.properties.a3, from: xs[i], to: xs[i + 1] });
      }
    }
  }
  return out;
}

export function featureAt(features, lon, lat) {
  for (const f of features) {
    const b = f.bbox;
    if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
    for (const poly of f.geometry.coordinates) {
      let inside = false;
      for (const ring of poly) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i];
          const [xj, yj] = ring[j];
          if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
        }
      }
      if (inside) return f;
    }
  }
  return null;
}

const MIN_WASSER_KM = 25; // kürzere Lücken (Meerengen, Rundungsreste) werden übergangen

/**
 * Baut aus Land-Intervallen (in Laufparameter t von 0 bis T) die Abfolge
 * Land / Wasser entlang der Linie. pointAt(t) liefert [lon, lat].
 */
function buildProfile(intervals, T, kmPerUnit, pointAt, seas) {
  intervals.sort((p, q) => p.a - q.a);
  const raw = [];
  let cur = 0;
  let landUnits = 0;
  for (const s of intervals) {
    if (s.b <= cur) continue;
    const a = Math.max(s.a, cur);
    if (a > cur + 1e-9) raw.push({ type: 'wasser', a: cur, b: a });
    raw.push({ type: 'land', name: s.name, a3: s.a3, a, b: s.b });
    landUnits += s.b - a;
    cur = s.b;
  }
  if (cur < T - 1e-9) raw.push({ type: 'wasser', a: cur, b: T });

  const segments = [];
  for (const s of raw) {
    const km = (s.b - s.a) * kmPerUnit;
    if (s.type === 'wasser' && km < MIN_WASSER_KM) continue;
    const last = segments[segments.length - 1];
    if (last && last.type === 'land' && s.type === 'land' && last.name === s.name) {
      last.b = s.b;
      last.km += km;
      continue;
    }
    segments.push({ ...s, km });
  }
  for (const s of segments) {
    if (s.type !== 'wasser') continue;
    const [lon, lat] = pointAt((s.a + s.b) / 2);
    s.name = featureAt(seas, lon, lat)?.properties.name ?? 'Meer';
  }

  const laender = [];
  for (const s of segments) if (s.type === 'land' && !laender.includes(s.name)) laender.push(s.name);
  return {
    segments,
    laender,
    a3: [...new Set(segments.filter((s) => s.type === 'land').map((s) => s.a3))],
    T,
    totalKm: T * kmPerUnit,
    wasserAnteil: 1 - landUnits / T,
  };
}

/** Einmal nach Osten um die Welt, beginnend am Ausgangspunkt. */
export function profileParallel(countries, seas, lat, lon0) {
  const intervals = [];
  for (const iv of intervalsAt(countries, 1, lat)) {
    const a = mod(iv.from - lon0, 360);
    const b = mod(iv.to - lon0, 360);
    if (iv.from <= lon0 && lon0 <= iv.to) {
      intervals.push({ ...iv, a: 0, b: iv.to - lon0 });
      intervals.push({ ...iv, a: iv.from - lon0 + 360, b: 360 });
    } else {
      intervals.push({ ...iv, a, b });
    }
  }
  const kmPerUnit = KM_PER_DEG * Math.cos(rad(lat));
  return buildProfile(intervals, 360, kmPerUnit, (t) => [wrapLon(lon0 + t), lat], seas);
}

/** Vom Nordpol zum Südpol entlang des Längengrads. */
export function profileMeridian(countries, seas, lon) {
  const intervals = intervalsAt(countries, 0, lon).map((iv) => ({ ...iv, a: 90 - iv.to, b: 90 - iv.from }));
  return buildProfile(intervals, 180, KM_PER_DEG, (t) => [lon, 90 - t], seas);
}

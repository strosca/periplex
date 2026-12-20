// Alle Orte Deutschlands (OpenStreetMap), spaltenweise geladen. Dient der Ortssuche,
// der Benennung angeklickter Punkte und der Ortsnamen-Karte.
import { haversine } from './geo.js';
import { loadJSON, norm } from './ui.js';

let orte;

export function ladeOrte() {
  orte ??= loadJSON('data/orte.json').then((d) => {
    const n = d.name.length;
    const lat = new Float32Array(n);
    const lon = new Float32Array(n);
    const key = new Array(n);
    for (let i = 0; i < n; i++) {
      lat[i] = d.lat[i] / 1e4;
      lon[i] = d.lon[i] / 1e4;
      key[i] = norm(d.name[i]);
    }
    return { n, name: d.name, lat, lon, art: d.art, land: d.land, laender: d.laender, key, einw: d.einw ?? null, fluss: d.fluss ?? null };
  });
  return orte;
}

const eintrag = (o, i) => ({ name: o.name[i], zusatz: o.laender[o.land[i]], lat: o.lat[i], lon: o.lon[i], art: o.art[i], einw: o.einw?.[i] ?? 0 });

/** Orte, deren Name mit q beginnt (wichtigste zuerst), aufgefüllt mit Treffern in der Wortmitte. */
export function sucheOrte(o, q, max = 8) {
  const k = norm(q);
  const vorn = [];
  const mitte = [];
  for (let i = 0; i < o.n && vorn.length < max; i++) {
    const p = o.key[i].indexOf(k);
    if (p === 0) vorn.push(eintrag(o, i));
    else if (p > 0 && mitte.length < max) mitte.push(eintrag(o, i));
  }
  return vorn.concat(mitte).slice(0, max);
}

/** Name des nächstgelegenen Ortes innerhalb von maxKm, sonst ''. Städte dürfen etwas weiter weg sein. */
export function naechsterOrt(o, lat, lon, maxKm = 4) {
  let best = -1;
  let bestWert = Infinity;
  const dLat = (maxKm * 3) / 111;
  for (let i = 0; i < o.n; i++) {
    if (Math.abs(o.lat[i] - lat) > dLat) continue;
    const km = haversine(lat, lon, o.lat[i], o.lon[i]);
    const a = o.art[i]; // Stadtteile nur aus nächster Nähe, sonst gewinnt „Süd“ gegen „Frankfurt“
    const reichweite = a === 0 ? maxKm * 4 : a === 1 ? maxKm * 1.5 : a === 3 || a === 4 ? maxKm * 0.4 : maxKm;
    if (km > reichweite) continue;
    const wert = km / reichweite;
    if (wert < bestWert) { best = i; bestWert = wert; }
  }
  return best < 0 ? '' : o.name[best];
}

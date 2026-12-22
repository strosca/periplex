"""Seite /einrichtung: dem Server sagen, wo der Datenordner liegt.

Bewusst ohne JavaScript (ein Formular, das an den Server geht). Geschützt mit dem
Einrichtungscode, den der Server beim Start ins Log schreibt.
"""
from __future__ import annotations

import asyncio
import secrets
from html import escape
from pathlib import Path
from urllib.parse import parse_qs

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse

from . import bestand as b

router = APIRouter()

STIL = """
:root{--bg:#f7f5f2;--fl:#fff;--tx:#1d1b19;--leise:#6b655e;--rand:#e4dfd8;--akz:#e07b2e;--gut:#2f8a4c;--schlecht:#c0392b;--warn:#b7791f}
@media (prefers-color-scheme:dark){:root{--bg:#15181c;--fl:#1d2126;--tx:#ecebe8;--leise:#a19c95;--rand:#2e343b;--akz:#f0924a;--gut:#57b876;--schlecht:#e5675a;--warn:#e0a84a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tx);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:760px;margin:0 auto;padding:32px 16px 64px}
h1{font-size:1.6rem;margin:0 0 4px}h2{font-size:1.1rem;margin:32px 0 8px}
p.leise,.leise{color:var(--leise)}
.karte{background:var(--fl);border:1px solid var(--rand);border-radius:12px;padding:16px 20px;margin:16px 0}
.meldung{border-left:4px solid var(--akz)}.meldung.gut{border-left-color:var(--gut)}.meldung.schlecht{border-left-color:var(--schlecht)}
label{display:block;font-weight:600;margin:12px 0 4px}
input[type=text],input[type=password]{width:100%;padding:10px 12px;border:1px solid var(--rand);border-radius:8px;background:var(--bg);color:var(--tx);font:inherit}
code,input.pfad{font-family:ui-monospace,Consolas,monospace;font-size:.92em}
button{margin-top:16px;padding:10px 18px;border:0;border-radius:8px;background:var(--akz);color:#fff;font:inherit;font-weight:600;cursor:pointer}
button.zweit{background:transparent;color:var(--tx);border:1px solid var(--rand)}
table{width:100%;border-collapse:collapse;font-size:.95rem}td{padding:6px 4px;border-top:1px solid var(--rand);vertical-align:top}
.ok{color:var(--gut)}.fehlt{color:var(--schlecht)}.optional{color:var(--warn)}
a{color:var(--akz)}pre{background:var(--bg);padding:10px 12px;border-radius:8px;overflow-x:auto}
"""


def _seite(inhalt: str) -> HTMLResponse:
    return HTMLResponse(f"""<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Periplus einrichten</title>
<link rel="icon" href="/img/icon.svg"><style>{STIL}</style></head><body><main>
<h1>Periplus einrichten</h1>
<p class="leise">Hier legst du fest, wo der Datenordner liegt (der Ordner <code>daten/</code> aus der Pipeline,
z.&nbsp;B. auf einer externen Platte unter <code>/mnt/…</code>).</p>
{inhalt}</main></body></html>""")


def _tabelle(pruefung: list[dict]) -> str:
    zeilen = []
    for t in pruefung:
        if t["ok"]:
            status = '<span class="ok">vorhanden</span>'
        elif t["gesperrt"]:
            status = f'<span class="fehlt">nicht lesbar:</span> <code>{escape(", ".join(t["gesperrt"]))}</code>'
        else:
            klasse = "fehlt" if t["pflicht"] else "optional"
            wort = "fehlt" if t["pflicht"] else "fehlt (optional)"
            status = f'<span class="{klasse}">{wort}:</span> <code>{escape(", ".join(t["fehlt"]))}</code>'
        zeilen.append(f"<tr><td>{escape(t['name'])}</td><td>{status}</td></tr>")
    return "<table>" + "".join(zeilen) + "</table>"


def _formular(pfad: str = "") -> str:
    return f"""<div class="karte"><form method="post" action="/einrichtung">
<label for="pfad">Datenordner auf dem Server</label>
<input class="pfad" type="text" id="pfad" name="pfad" value="{escape(pfad)}" placeholder="/mnt/ssd/periplus/daten" required>
<label for="code">Einrichtungscode</label>
<input type="password" id="code" name="code" autocomplete="off" required>
<p class="leise">Der Code steht im Log des Servers: <code>journalctl -u periplus-api | grep Einrichtungscode</code>
oder in der Einstellungsdatei <code>{escape(str(b.KONFIG))}</code>.</p>
<button type="submit" name="aktion" value="speichern">Prüfen und übernehmen</button>
<button class="zweit" type="submit" name="aktion" value="neu">Nur neu einlesen</button>
</form></div>"""


@router.get("/einrichtung")
def zeige():
    best = b.aktuell()
    teile = []
    if best.ordner is None:
        teile.append('<div class="karte meldung"><strong>Noch kein Datenordner festgelegt.</strong></div>')
    else:
        art = "gut" if best.bereit else "schlecht"
        text = "Die App ist einsatzbereit." if best.bereit else "Der Ordner ist unvollständig – die App startet so nicht."
        if not best.ordner.is_dir():
            text = "Der Ordner existiert nicht (ist die Platte eingebunden?)."
        teile.append(f'<div class="karte meldung {art}"><strong>{text}</strong><br>'
                     f'<span class="leise">Datenordner: <code>{escape(str(best.ordner))}</code></span>'
                     + (' · <a href="/">zur App</a>' if best.bereit else "") + "</div>")
        offen = [name for name, da in best.aufbereitung().items() if not da]
        if offen:
            teile.append('<div class="karte meldung">Wird noch für schnelle Abfragen aufbereitet: '
                         f'<code>{escape(", ".join(offen))}</code>. Bis dahin dauern Abfragen länger.</div>')
        if best.pruefung:
            teile.append("<h2>Inhalt</h2>" + _tabelle(best.pruefung))
    teile.append("<h2>Datenordner ändern</h2>" + _formular(str(best.ordner or "")))
    return _seite("".join(teile))


@router.post("/einrichtung")
async def speichere(request: Request):
    form = {k: v[0] for k, v in parse_qs((await request.body()).decode("utf-8", "replace")).items()}
    pfad_text = form.get("pfad", "").strip()
    if not secrets.compare_digest(form.get("code", "").strip().encode(), b.einrichtungscode().encode()):
        await asyncio.sleep(1.5)  # Raten bremsen
        return _seite('<div class="karte meldung schlecht"><strong>Der Einrichtungscode stimmt nicht.</strong></div>'
                      + _formular(pfad_text))

    if form.get("aktion") == "neu":
        best = b.neu_laden()
        return _seite(f'<div class="karte meldung gut"><strong>Neu eingelesen.</strong> '
                      f'{"Die App ist einsatzbereit." if best.bereit else "Es fehlen noch Pflichtteile."}'
                      f' <a href="/einrichtung">Übersicht</a></div>')

    ordner = Path(pfad_text)
    fehler = None
    if not pfad_text or not ordner.is_absolute():
        fehler = "Bitte einen vollständigen Pfad angeben, der mit / beginnt."
    elif not ordner.exists():
        fehler = "Diesen Ordner gibt es nicht. Ist die Platte eingebunden (<code>mount</code>, <code>/etc/fstab</code>)?"
    elif not ordner.is_dir():
        fehler = "Das ist eine Datei, kein Ordner."
    if fehler:
        return _seite(f'<div class="karte meldung schlecht"><strong>{fehler}</strong></div>' + _formular(pfad_text))

    pruefung = b.pruefe(ordner)
    if not b.vollstaendig(pruefung):
        hinweis = ""
        vorschlag = b.vorschlaege(ordner)
        if vorschlag:
            hinweis = ("<p>Meintest du vielleicht: " + ", ".join(f"<code>{escape(str(v))}</code>" for v in vorschlag)
                       + "?</p>")
        return _seite('<div class="karte meldung schlecht"><strong>In diesem Ordner fehlen Pflichtteile – '
                      'nichts geändert.</strong>' + hinweis + "</div>" + _tabelle(pruefung) + _formular(pfad_text))

    werte = b.lies_einstellungen()
    werte["daten"] = str(ordner)
    b.schreibe_einstellungen(werte)
    best = b.neu_laden()
    return _seite('<div class="karte meldung gut"><strong>Übernommen.</strong> Die App nutzt jetzt '
                  f'<code>{escape(str(best.ordner))}</code>. <a href="/">Zur App</a></div>' + _tabelle(best.pruefung))

"""Entwicklungshelfer: öffnet eine Seite in Edge/Chrome (headless), wartet in Echtzeit,
gibt Konsolenmeldungen aus, wertet optional JavaScript aus und speichert einen Screenshot.

    .venv/Scripts/python tools/browser_check.py URL --shot out.png [--wait 6] [--size 1400x900]
                                                [--eval "JS-Ausdruck"] [--dark|--light]

Benötigt: pip install websocket-client
"""
import argparse
import base64
import json
import os
import subprocess
import tempfile
import time
import urllib.request

import websocket

BROWSERS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--shot")
    ap.add_argument("--wait", type=float, default=6)
    ap.add_argument("--size", default="1400x900")
    ap.add_argument("--eval", action="append", default=[])
    ap.add_argument("--dark", action="store_true")
    ap.add_argument("--light", action="store_true")
    ap.add_argument("--port", type=int, default=9333)
    args = ap.parse_args()
    w, h = (int(x) for x in args.size.split("x"))

    exe = next(p for p in BROWSERS if os.path.exists(p))
    profile = tempfile.mkdtemp(prefix="browser-check-")
    proc = subprocess.Popen(
        [exe, "--headless=new", "--enable-unsafe-swiftshader", f"--remote-debugging-port={args.port}",
         "--remote-allow-origins=*", f"--user-data-dir={profile}", f"--window-size={w},{h}", "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        target = None
        for _ in range(50):
            try:
                tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{args.port}/json"))
                target = next(t for t in tabs if t["type"] == "page")
                break
            except Exception:
                time.sleep(0.2)
        ws = websocket.create_connection(target["webSocketDebuggerUrl"], timeout=30)
        msg_id = 0

        def send(method, **params):
            nonlocal msg_id
            msg_id += 1
            ws.send(json.dumps({"id": msg_id, "method": method, "params": params}))
            while True:
                m = json.loads(ws.recv())
                if m.get("id") == msg_id:
                    return m.get("result", m)
                report(m)

        def report(m):
            if m.get("method") == "Runtime.consoleAPICalled":
                p = m["params"]
                print(f"[console.{p['type']}]", " ".join(str(a.get("value", a.get("description", ""))) for a in p["args"])[:600])
            elif m.get("method") == "Runtime.exceptionThrown":
                d = m["params"]["exceptionDetails"]
                print("[exception]", d.get("exception", {}).get("description", d.get("text"))[:800])
            elif m.get("method") == "Log.entryAdded":
                e = m["params"]["entry"]
                print(f"[log.{e['level']}]", e["text"][:400], e.get("url", ""))

        send("Runtime.enable")
        send("Log.enable")
        send("Page.enable")
        send("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=w < 600)
        if args.dark or args.light:
            send("Emulation.setEmulatedMedia", features=[{"name": "prefers-color-scheme", "value": "dark" if args.dark else "light"}])
        send("Page.navigate", url=args.url)

        end = time.time() + args.wait
        ws.settimeout(0.5)
        while time.time() < end:
            try:
                report(json.loads(ws.recv()))
            except websocket.WebSocketTimeoutException:
                pass
        ws.settimeout(30)

        for expr in args.eval:
            r = send("Runtime.evaluate", expression=expr, awaitPromise=True, returnByValue=True)
            value = r.get("result", {}).get("value", r)
            if isinstance(value, str) and value.startswith("data:image/") and args.shot:
                # Ausdruck lieferte ein Bild als Data-URL: neben dem Screenshot ablegen
                out = args.shot.rsplit(".", 1)[0] + ".eval.png"
                with open(out, "wb") as f:
                    f.write(base64.b64decode(value.split(",", 1)[1]))
                print("[eval] Bild:", out)
            else:
                print("[eval]", json.dumps(value, ensure_ascii=False)[:3000])
            time.sleep(1.5)
        if args.shot:
            r = send("Page.captureScreenshot", format="png")
            with open(args.shot, "wb") as f:
                f.write(base64.b64decode(r["data"]))
            print("Screenshot:", args.shot)
        ws.close()
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()

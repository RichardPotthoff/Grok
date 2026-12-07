#!/usr/bin/env python3
"""Build the single-file Drawing app that the ESP32 serves at /app/ (v91).

    python3 esp32-stream/tools/build-app.py          # from cutter-es6/ (any cwd works)

Run it BEFORE mcconfig (needs python3 + beautifulsoup4: `pip install beautifulsoup4`). It

  1. converts drawing_anyui.html + its ES modules to one IIFE page with es6_iife_drawing_anyui.py (minified),
  2. makes it self-contained: inlines drawing_anyui.css, embeds favicon.svg / icon-180.png as data: URLs, drops the
     manifest link (the page is served at /app/, not as an installable PWA) and adds a head script that sets
     window.CUTTER_APP_DOWNLOAD only when the page is served over http(s) from a path starting with /app,
  3. writes esp32-stream/appdata/ (git-ignored; manifest.json embeds these as flash resources, not RAM):
        cutter-app.gz     gzip -9 (mtime 0, so the bytes are reproducible)    served to browsers that accept gzip
        cutter-app.raw    the same page, uncompressed                          /app/download and non-gzip clients
        cutter-app.meta   {"raw": bytes, "gz": bytes, "etag": "<sha256[:16]>"}

Without appdata/ the firmware still builds (mcconfig warns "no data match"); /app then answers 503 "app not built".
"""
import base64, contextlib, gzip, hashlib, io, json, os, re, sys

# The converter iterates Python sets (module / CSS order), so the output depends on PYTHONHASHSEED: pin it so that
# the same sources always give the same bytes (and the same etag).
if os.environ.get("PYTHONHASHSEED") != "0":
    os.environ["PYTHONHASHSEED"] = "0"
    os.execv(sys.executable, [sys.executable] + sys.argv)
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))          # cutter-es6/
OUT = os.environ.get("CUTTER_APP_OUT") or os.path.join(ROOT, "esp32-stream", "appdata")   # CUTTER_APP_OUT: tests

# Runs first in <head>. The Download button of the app exists only when this sets the URL.
HEAD_SCRIPT = ('<script>(function(){var l=location;if((l.protocol==="http:"||l.protocol==="https:")'
               '&&/^\\/app(\\/|$)/.test(l.pathname))window.CUTTER_APP_DOWNLOAD=l.origin+"/app/download";})();</script>')


def data_url(path, mime):
    with open(os.path.join(ROOT, path), "rb") as f:
        return "data:%s;base64,%s" % (mime, base64.b64encode(f.read()).decode())


def build_html():
    sys.path.insert(0, ROOT)
    os.chdir(ROOT)          # the converter resolves ./es6, ./anyui relative to the cwd
    try:
        import bs4  # noqa: F401  (the converter needs it)
    except ImportError:
        raise SystemExit("build-app: python module bs4 is missing for %s.\n"
                         "  install it:  sudo apt install python3-bs4   (or: pip install beautifulsoup4)\n"
                         "  the ESP-IDF python (after `source export.sh`) does not have it: run this script with /usr/bin/python3 "
                         "or before sourcing export.sh" % sys.executable)
    import es6_iife_drawing_anyui as conv
    chatter = io.StringIO()
    with contextlib.redirect_stdout(chatter):
        html = conv.process_html("drawing_anyui.html", minify=True, output_file=None)
    if "--verbose" in sys.argv:
        sys.stdout.write(chatter.getvalue())
    # self-contained: stylesheet, icons; no manifest (relative ./manifest.json would 404 under /app/)
    css = open(os.path.join(ROOT, "drawing_anyui.css"), encoding="utf-8").read().strip()
    n = 0
    html, k = re.subn(r'<link href="\./drawing_anyui\.css" rel="stylesheet"/?>', lambda m: "<style>" + css + "</style>", html)
    n += k
    html, k = re.subn(r'<link href="\./manifest\.json" rel="manifest"/?>\s*', "", html)
    n += k
    html, k = re.subn(r'<link href="\./favicon\.svg" rel="icon" type="image/svg\+xml"/?>',
                      lambda m: '<link href="%s" rel="icon" type="image/svg+xml"/>' % data_url("favicon.svg", "image/svg+xml"), html)
    n += k
    html, k = re.subn(r'<link href="\./icon-180\.png" rel="apple-touch-icon"/?>',
                      lambda m: '<link href="%s" rel="apple-touch-icon"/>' % data_url("icon-180.png", "image/png"), html)
    n += k
    if n != 4:
        raise SystemExit("build-app: expected to rewrite 4 <link> tags, rewrote %d (did drawing_anyui.html change?)" % n)
    if re.search(r'<link[^>]+href="\./', html) or re.search(r'<script[^>]+src=', html):
        raise SystemExit("build-app: the bundle still references external files")
    html, k = re.subn(r"<head>", "<head>" + HEAD_SCRIPT, html, count=1)
    if k != 1:
        raise SystemExit("build-app: no <head>")
    return html.encode("utf-8")


def main():
    raw = build_html()
    gz = gzip.compress(raw, compresslevel=9, mtime=0)
    etag = hashlib.sha256(raw).hexdigest()[:16]
    os.makedirs(OUT, exist_ok=True)
    for name, data in (("cutter-app.raw", raw), ("cutter-app.gz", gz),
                       ("cutter-app.meta", json.dumps({"raw": len(raw), "gz": len(gz), "etag": etag}).encode())):
        with open(os.path.join(OUT, name), "wb") as f:
            f.write(data)
    print("build-app: raw %d B, gzip %d B, etag %s -> %s" % (len(raw), len(gz), etag, os.path.relpath(OUT)))


if __name__ == "__main__":
    main()

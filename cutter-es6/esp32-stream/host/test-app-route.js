#!/usr/bin/env node
// v91 unit tests (Node; no Moddable): app-route.js (headers, chunked serving, idle policy), tools/build-app.py (the bundle
// builds, is self-contained and reproducible, the gzip round-trips) and ../es6/clipboard.js (non-secure-context fallback).
//   node host/test-app-route.js
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import zlib from "node:zlib";
import { makeAppRoute, acceptsGzip } from "../app-route.js";
import { copyText, pasteText } from "../../es6/clipboard.js";

const here = dirname(fileURLToPath(import.meta.url));

// Moddable's ArrayBuffer.fromString / String.fromArrayBuffer
ArrayBuffer.fromString ??= (s) => { const b = new TextEncoder().encode(s); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
String.fromArrayBuffer ??= (b) => new TextDecoder().decode(b);

/** fake flash resources: like Moddable's Resource (a host buffer: byteLength, usable as the buffer of a Uint8Array view) */
function makeResource(files) {
  return class Resource extends ArrayBuffer {
    constructor(name) {
      if (!(name in files)) throw new URIError("Resource not found: " + name);
      super(files[name].byteLength);
      new Uint8Array(this).set(files[name]);
    }
    static exists(name) { return name in files; }
  };
}

/** drives a route like the Moddable HTTP server: onResponse -> respond(headers) -> onWritable(window) until content-length is reached */
function run(route, windowSize) {
  const out = { status: 0, headers: new Map(), chunks: [], writes: 0, maxWrite: 0 };
  let total = Infinity, got = 0, done = false;
  const conn = {
    route,
    respond(r) { out.status = r.status; out.headers = r.headers; total = Number(r.headers.get("content-length") ?? Infinity); },
    write(u8) {
      assert.ok(u8.byteLength <= windowSize, "write larger than the window");
      assert.ok(u8.byteLength <= total - got, "write beyond content-length");
      out.chunks.push(Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength)); out.writes++; out.maxWrite = Math.max(out.maxWrite, u8.byteLength); got += u8.byteLength;
    },
  };
  route.onResponse.call(conn, { status: 200, headers: new Map() });
  let guard = 0;
  while (got < total) { assert.ok(++guard < 1e6, "no progress"); route.onWritable.call(conn, Math.min(windowSize, total - got)); }
  if (route.onDone) route.onDone.call(conn);
  out.body = Buffer.concat(out.chunks);
  return out;
}
const req = (path, headers = {}, query = "") => ({ method: "GET", path, query, headers: new Map(Object.entries(headers)) });

const RAW = Buffer.from("<!doctype html><title>x</title>" + "0123456789abcdef".repeat(1000));
const GZ = zlib.gzipSync(RAW, { level: 9 });
const META = Buffer.from(JSON.stringify({ raw: RAW.length, gz: GZ.length, etag: "deadbeef" }));
const files = { "cutter-app.gz": GZ, "cutter-app.raw": RAW, "cutter-app.meta": META };

function testAcceptsGzip() {
  assert.equal(acceptsGzip("gzip, deflate, br"), true);
  assert.equal(acceptsGzip("GZIP"), true);
  assert.equal(acceptsGzip("deflate, gzip;q=0.5"), true);
  assert.equal(acceptsGzip("gzip;q=0"), false);
  assert.equal(acceptsGzip("identity"), false);
  assert.equal(acceptsGzip(""), false);
  assert.equal(acceptsGzip(undefined), false);
  assert.equal(acceptsGzip("*"), true);
  console.log("ok accept-encoding parsing");
}

function testServing() {
  const app = makeAppRoute({ Resource: makeResource(files) });
  assert.equal(app.handle(req("/status")), undefined);
  assert.equal(app.handle(req("/app/x")), undefined);
  for (const path of ["/app/", "/app"]) {
    for (const win of [1, 7, 536, 1460, 5744, 1e9]) {
      const r = run(app.handle(req(path, { "accept-encoding": "gzip, deflate" })), win);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("content-encoding"), "gzip");
      assert.equal(r.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(r.headers.get("content-length"), GZ.length);
      assert.equal(r.headers.get("etag"), '"deadbeef-gz"');
      assert.equal(r.headers.get("vary"), "accept-encoding");
      assert.match(r.headers.get("cache-control"), /no-cache/);
      assert.ok(r.body.equals(GZ), `${path} window ${win}: all gz bytes`);
      assert.ok(r.maxWrite <= win);
      assert.ok(zlib.gunzipSync(r.body).equals(RAW), "gzip round-trips to the page");
    }
  }
  // no gzip -> raw copy
  let r = run(app.handle(req("/app/", { "accept-encoding": "identity" })), 1460);
  assert.equal(r.headers.get("content-encoding"), undefined);
  assert.equal(r.headers.get("content-length"), RAW.length);
  assert.equal(r.headers.get("etag"), '"deadbeef"');
  assert.ok(r.body.equals(RAW));
  r = run(app.handle(req("/app/")), 1460);     // no Accept-Encoding header at all
  assert.ok(r.body.equals(RAW));
  // download: raw, attachment, no cache
  r = run(app.handle(req("/app/download", { "accept-encoding": "gzip" })), 1460);
  assert.equal(r.headers.get("content-disposition"), 'attachment; filename="cutter-drawing.html"');
  assert.equal(r.headers.get("content-encoding"), undefined);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.ok(r.body.equals(RAW));
  r = run(app.handle(req("/app/download", {}, "gz=1")), 1460);
  assert.equal(r.headers.get("content-encoding"), "gzip");
  assert.equal(r.headers.get("content-disposition"), 'attachment; filename="cutter-drawing.html"');
  assert.ok(r.body.equals(GZ));
  // 304 on a matching etag (page only)
  r = run(app.handle(req("/app/", { "accept-encoding": "gzip", "if-none-match": '"deadbeef-gz"' })), 1460);
  assert.equal(r.status, 304);
  assert.equal(r.headers.get("content-length"), 0);
  assert.equal(r.body.length, 0);
  r = run(app.handle(req("/app/", { "accept-encoding": "gzip", "if-none-match": '"other"' })), 1460);
  assert.equal(r.status, 200);
  assert.equal(app.active.size, 0, "every finished transfer released its slot");
  // gzip-only and raw-only builds
  const gzOnly = makeAppRoute({ Resource: makeResource({ "cutter-app.gz": GZ }) });
  assert.ok(run(gzOnly.handle(req("/app/download")), 1460).body.equals(GZ), "no raw copy: download falls back to gzip");
  assert.ok(run(gzOnly.handle(req("/app/", { "accept-encoding": "identity" })), 1460).body.equals(GZ));
  const rawOnly = makeAppRoute({ Resource: makeResource({ "cutter-app.raw": RAW }) });
  assert.ok(run(rawOnly.handle(req("/app/", { "accept-encoding": "gzip" })), 1460).body.equals(RAW));
  console.log("ok serving: headers, every window size, complete bytes, download, 304, fallbacks");
}

function testPolicy() {
  let busy = null, t = 0;
  const app = makeAppRoute({ Resource: makeResource(files), isBusy: () => busy, now: () => t });
  // stream running: refused with 503 + retry-after, nothing served
  busy = "stream running; /stop first";
  for (const p of ["/app/", "/app", "/app/download"]) {
    const r = run(app.handle(req(p, { "accept-encoding": "gzip" })), 100);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "30");
    assert.match(r.body.toString(), /stream is running|stream running/);
    assert.equal(r.headers.get("content-encoding"), undefined);
  }
  assert.equal(app.active.size, 0);
  busy = null;
  // at most 2 transfers at once
  const a = app.handle(req("/app/")), b = app.handle(req("/app/")), c = app.handle(req("/app/"));
  assert.equal(app.active.size, 2);
  const rc = run(c, 1460);
  assert.equal(rc.status, 503);
  assert.equal(rc.headers.get("retry-after"), "5");
  a.onDone(); assert.equal(app.active.size, 1);
  b.onError(); assert.equal(app.active.size, 0);
  // a client that vanished (no onDone / onError) is forgotten after staleMs
  app.handle(req("/app/")); app.handle(req("/app/"));
  assert.equal(run(app.handle(req("/app/")), 1460).status, 503);
  t = 61000;
  assert.equal(run(app.handle(req("/app/")), 1460).status, 200);
  // not built
  const none = makeAppRoute({ Resource: makeResource({}) });
  const r = run(none.handle(req("/app/")), 100);
  assert.equal(r.status, 503);
  assert.match(r.body.toString(), /build-app\.py/);
  // gzip-less browser and no raw copy
  const gzOnly = makeAppRoute({ Resource: makeResource({ "cutter-app.gz": GZ }) });
  assert.equal(run(gzOnly.handle(req("/app/", { "accept-encoding": "identity" })), 100).status, 200); // falls back to the only copy
  console.log("ok policy: 503 while streaming, 2 transfers max, stale slots, not built");
}

function testBundle() {
  const out = mkdtempSync(join(tmpdir(), "cutter-app-"));
  try {
    const build = () => spawnSync("python3", [join(here, "..", "tools", "build-app.py")], { env: { ...process.env, CUTTER_APP_OUT: out }, encoding: "utf8" });
    let r = build();
    if (r.status !== 0 && /No module named 'bs4'|ModuleNotFoundError/.test(r.stderr)) { console.log("SKIP bundle test: python3 + beautifulsoup4 needed (pip install beautifulsoup4)"); return; }
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const raw = readFileSync(join(out, "cutter-app.raw")), gz = readFileSync(join(out, "cutter-app.gz")), meta = JSON.parse(readFileSync(join(out, "cutter-app.meta"), "utf8"));
    assert.ok(zlib.gunzipSync(gz).equals(raw), "gz resource round-trips to the raw page");
    assert.equal(meta.raw, raw.length); assert.equal(meta.gz, gz.length); assert.match(meta.etag, /^[0-9a-f]{16}$/);
    assert.ok(gz.length < raw.length / 2);
    const html = raw.toString("utf8");
    assert.match(html, /^<!DOCTYPE html>/i);
    assert.ok(!/<script[^>]+\bsrc=/i.test(html), "no external scripts");
    assert.ok(!/<link[^>]+href="\.\//i.test(html), "no relative links (stylesheet, manifest, icons inlined)");
    assert.ok(html.includes("CUTTER_APP_DOWNLOAD"), "head script that enables the Download app button");
    assert.ok(html.includes("Download app"), "the button exists in the bundle");
    assert.ok(/execCommand\(.copy.\)|execCommand\("copy"\)/.test(html), "clipboard fallback is bundled");
    assert.ok(/isSecureContext/.test(html), "service worker registration is guarded");
    let n = 0;
    for (const m of html.matchAll(/<script(?: type="text\/javascript")?>([\s\S]*?)<\/script>/g)) { new vm.Script(m[1]); n++; }   // every inline script parses as a classic script
    assert.equal(n, 3, "inline scripts found: " + n + " (iOS detect, CUTTER_APP_DOWNLOAD, the bundle)");
    assert.ok(!/^\s*(import|export)\s/m.test(html.split(/<script[^>]*>/).slice(1).join("")), "no ES module syntax left");
    // every name a module imports must be exported by the module it imports from (the converter once turned
    // `isTrashPath` into `isTr:hPath` and `pasteText` into `p:teText`: a name that "as" cut in two)
    const exported = new Map();
    for (const m of html.matchAll(/global\.modules\["([^"]+)"\]=\{([^}]*)\}/g))
      exported.set(m[1], new Set(m[2].split(",").map((e) => e.split(":")[0].trim()).filter(Boolean)));
    let checked = 0;
    for (const m of html.matchAll(/let\s*\{([^}]*)\}\s*=\s*modules\["([^"]+)"\]/g)) {
      assert.ok(exported.has(m[2]), "imported module " + m[2] + " is bundled");
      for (const name of m[1].split(",").map((e) => e.split(":")[0].trim()).filter(Boolean)) {
        assert.ok(exported.get(m[2]).has(name), `import { ${name} } from ${m[2]}: not exported`);
        checked++;
      }
    }
    assert.ok(checked > 40, "import names checked: " + checked);
    assert.ok(exported.get("clipboard.js").has("pasteText") && exported.get("drawing-repl.js").has("isTrashPath"));
    // the same sources give the same bytes
    r = build(); assert.equal(r.status, 0);
    assert.ok(readFileSync(join(out, "cutter-app.raw")).equals(raw), "reproducible");
    console.log(`ok bundle: ${checked} imported names resolve; raw ${raw.length} B, gzip ${gz.length} B, etag ${meta.etag}, ${n} inline scripts parse`);
  } finally { rmSync(out, { recursive: true, force: true }); }
}

async function testClipboard() {
  // secure context: navigator.clipboard first
  let written = null;
  const secure = { isSecureContext: true, navigator: { clipboard: { writeText: async (t) => { written = t; }, readText: async () => "from clipboard" } } };
  assert.equal(await copyText("abc", secure), "clipboard"); assert.equal(written, "abc");
  assert.equal(await pasteText(secure), "from clipboard");
  // fake DOM for the fallbacks
  const calls = [];
  const el = (tag) => ({ tag, style: {}, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, append(...c) { this.children.push(...c); }, remove() { calls.push("remove " + tag); }, focus() {}, select() { calls.push("select"); }, setSelectionRange(a, b) { calls.push("range " + a + "-" + b); } });
  const dom = (execOk) => ({ createElement: el, body: el("body"), execCommand: (c) => { calls.push("exec " + c); return execOk; } });
  // http://10.0.0.39/app/: no navigator.clipboard, isSecureContext false
  let env = { isSecureContext: false, navigator: {}, document: dom(true) };
  assert.equal(await copyText("héllo", env), "execCommand");
  assert.deepEqual(calls.slice(0, 4), ["select", "range 0-5", "exec copy", "remove textarea"]);
  assert.equal(env.document.body.children.length, 1, "textarea was appended to the body");
  // navigator.clipboard present but rejecting -> still falls back
  calls.length = 0;
  env = { isSecureContext: true, navigator: { clipboard: { writeText: async () => { throw new Error("NotAllowedError"); } } }, document: dom(true) };
  assert.equal(await copyText("x", env), "execCommand");
  // insecure context with a clipboard object (should not happen) is not trusted
  env = { isSecureContext: false, navigator: { clipboard: { writeText: async () => { throw new Error("must not be called"); } } }, document: dom(true) };
  assert.equal(await copyText("x", env), "execCommand");
  // execCommand fails / no document
  env = { isSecureContext: false, navigator: {}, document: dom(false) };
  assert.equal(await copyText("x", env), "");
  assert.equal(await copyText("x", { isSecureContext: false, navigator: {} }), "");
  // paste: no readText -> visible dialog; OK returns the textarea value, Cancel returns null
  for (const [button, want] of [["ok", "pasted text"], ["cancel", null]]) {
    const d = dom(true);
    env = { isSecureContext: false, navigator: {}, document: d };
    const p = pasteText(env, "Paste script");
    const overlay = d.body.children[0];
    assert.ok(overlay, "dialog added");
    const form = overlay.children[0];
    const ta = form.children.find((c) => c.tag === "textarea");
    ta.value = "pasted text";
    if (button === "ok") form.onsubmit({ preventDefault() {} });
    else form.children[2].children.find((c) => c.textContent === "Cancel").onclick();
    assert.equal(await p, want);
    assert.ok(calls.includes("remove div"), "dialog removed");
  }
  // readText rejects -> dialog too
  const d2 = dom(true);
  const p2 = pasteText({ isSecureContext: true, navigator: { clipboard: { readText: async () => { throw new Error("denied"); } } }, document: d2 });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(d2.body.children.length, 1);
  d2.body.children[0].children[0].children.find((c) => c.tag === "textarea").value = "z";
  d2.body.children[0].children[0].onsubmit({ preventDefault() {} });
  assert.equal(await p2, "z");
  assert.equal(await pasteText({ isSecureContext: false, navigator: {} }), null, "no document: null");
  console.log("ok clipboard: secure path, execCommand fallback, paste dialog");
}

testAcceptsGzip();
testServing();
testPolicy();
testBundle();
await testClipboard();
console.log("test-app-route: all passed");

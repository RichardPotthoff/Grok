#!/usr/bin/env node
// v92 unit tests (Node; no Moddable): script-store.js (names, streaming upload, limits, replace, delete) over an
// in-memory fs, job-runner.js (the app's SPINE_PRINT_SCRIPT as a job -> the duck, checksum 6b7c6f19 under V8; syntax /
// runtime / library / request errors; device-script imports; library show3D does not hijack the print),
// job-cursor.js (cutter-cb fast path and the arcs() fallback) and http-body.js (CORS, body route).
//   node host/test-job.js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DrawingRepl, SPINE_PRINT_SCRIPT } from "../../es6/drawing-repl.js";
import { printerDefaults } from "../../es6/gcode.js";
import { cutterCbState } from "../../es6-cb/cutter-cb.js";
import { cutterCursor, cursorReset, cursorNext } from "../../es6-cb/cutter-cursor.js";
import { gcodeRing, DONE } from "../../es6-cb/gcode-ring.js";
import { makeJobRunner, errorInfo, compileNeed, memoryError } from "../job-runner.js";
import { jobCursor } from "../job-cursor.js";
import { makeScriptStore, scriptName, fileOf, nameOf } from "../script-store.js";
import { corsAllowed, cors, bodyRoute } from "../http-body.js";

ArrayBuffer.fromString ??= (s) => { const b = new TextEncoder().encode(s); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
String.fromArrayBuffer ??= (b) => new TextDecoder().decode(b);
let n = 0;
const t = async (name, f) => { await f(); n++; console.log("ok  ", name); };

function memFs(total = 65536) {
  const files = new Map();
  return {
    files,
    list: () => [...files].map(([file, b]) => ({ file, size: b.length })),
    read: (f) => new TextDecoder().decode(files.get(f)),
    remove: (f) => files.delete(f),
    open(f) { const parts = []; files.set(f, new Uint8Array(0)); return { write(v) { parts.push(v.slice()); }, close() { files.set(f, Buffer.concat(parts)); } }; },
    rename(from, to) { files.set(to, files.get(from)); files.delete(from); },
    info: () => ({ total, used: [...files.values()].reduce((a, b) => a + 4096 * Math.ceil((b.length || 1) / 4096), 0) }),
  };
}
const enc = (s) => new TextEncoder().encode(s);
function put(store, name, text, split = 7) {
  const b = enc(text), w = store.begin(name, b.length);
  for (let i = 0; i < b.length; i += split) w.write(b.subarray(i, i + split));
  return w.commit();
}
function drain(r) {
  const jc = jobCursor(r.block, { cutterCbState, cutterCursor, cursorReset, cursorNext });
  jc.reset();
  const g = gcodeRing(r.printer, jc.cursor, { next: jc.next, now: Date.now });
  let h = 0x811c9dc5, bytes = 0;
  for (;;) {
    const st = g.produce(Date.now() + 1000);
    let k = g.ready();
    while (k > 0) {
      const pos = g.pos(), m = Math.min(k, g.R - pos);
      for (let i = 0; i < m; i++) { h ^= g.buf[pos + i]; h = Math.imul(h, 16777619) >>> 0; }
      g.consume(m); bytes += m; k -= m;
    }
    if (st === DONE) break;
  }
  return { kind: jc.kind, bytes, lines: g.lines, fnv: h.toString(16).padStart(8, "0") };
}
const splitDuck = () => {
  const a = SPINE_PRINT_SCRIPT.indexOf("// the cutter outline: duck");
  const b = SPINE_PRINT_SCRIPT.indexOf("\n", SPINE_PRINT_SCRIPT.indexOf("const duck = scale(")) + 1;
  return {
    lib: SPINE_PRINT_SCRIPT.slice(0, b) + 'store("outline", duck);\nshow3D(duck, printer());\n',
    job: SPINE_PRINT_SCRIPT.slice(0, a) + 'const duck = await load("duck/outline");\n' + SPINE_PRINT_SCRIPT.slice(b),
  };
};

await t("scriptName / fileOf / nameOf", () => {
  assert.equal(scriptName("lib/duck.js"), "lib/duck");
  assert.equal(scriptName("My parts_1.v2"), "My parts_1.v2");
  assert.equal(scriptName("/lib\\duck/"), "lib/duck");
  for (const bad of ["", "../x", "a//b", "x?y", "a/../b", " a", "x".repeat(65)]) assert.throws(() => scriptName(bad), Error, bad);
  assert.equal(fileOf("lib/duck"), "lib%2Fduck.js");
  assert.equal(nameOf("lib%2Fduck.js"), "lib/duck");
  assert.equal(nameOf("x.js.tmp"), null);
});
await t("store: streaming upload, replace, list, read, delete, info", () => {
  const fs = memFs(), s = makeScriptStore(fs);
  assert.deepEqual(s.list(), []);
  assert.deepEqual(put(s, "lib/duck.js", "store('a', 1);\n"), { name: "lib/duck", size: 15 });
  put(s, "b", "");
  assert.deepEqual(s.list(), [{ name: "b", size: 0 }, { name: "lib/duck", size: 15 }]);
  assert.equal(s.read("lib/duck"), "store('a', 1);\n");
  assert.equal(s.read("b"), "");
  assert.equal(s.read("nope"), undefined);
  put(s, "lib/duck", "x");
  assert.equal(s.read("lib/duck"), "x");
  assert.ok(![...fs.files.keys()].some((f) => f.endsWith(".tmp")));
  assert.equal(s.info().scripts, 2);
  assert.ok(s.remove("b"));
  assert.equal(s.exists("b"), false);
});
await t("store: limits, incomplete and aborted uploads leave the old script", () => {
  const fs = memFs(20480), s = makeScriptStore(fs, { maxScript: 1000 });
  put(s, "k", "old");
  assert.throws(() => s.begin("big", 1001), /too large/);
  assert.throws(() => s.begin("k", 900).write(new Uint8Array(901)), /more data/);
  const w = s.begin("k", 10); w.write(enc("new")); assert.throws(() => w.commit(), /incomplete/);
  const w2 = s.begin("k", 3); w2.write(enc("new")); w2.abort();
  assert.equal(s.read("k"), "old");
  put(s, "k2", "y"); put(s, "k3", "y");
  assert.throws(() => s.begin("k4", 10), /full/);
});
const runner = (store) => makeJobRunner({ DrawingRepl, printerDefaults, store, log: () => {} });
await t("job: the app's spine example -> duck, cutter-cb, V8 checksum 6b7c6f19", async () => {
  const r = await runner(null).run({ script: SPINE_PRINT_SCRIPT });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.via, "show3D");
  assert.deepEqual(drain(r), { kind: "cutter-cb", bytes: 1117699, lines: 35084, fnv: "6b7c6f19" });
});
await t("job: printer settings reach printer() (and change the G-code)", async () => {
  const r = await runner(null).run({ script: 'stream(seq(seg(10), turn(90 * deg), seg(10)), printer({ feed: 600 }));', printer: { filamentDiameter: 2.85 } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.printer.filamentDiameter, 2.85);
  assert.equal(r.printer.feed, 600);
  assert.equal(drain(r).kind, "generator");
});
await t("job: device library script (store/load), library show3D ignored", async () => {
  const fs = memFs(1 << 20), s = makeScriptStore(fs);
  const { lib, job } = splitDuck();
  put(s, "duck", lib);
  const r = await runner(s).run({ script: job });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.deepEqual(r.devScripts, ["duck"]);
  assert.equal(drain(r).fnv, "6b7c6f19");
});
await t("job: errors (syntax, runtime line, library, nothing printed, request)", async () => {
  const R = runner(makeScriptStore(memFs(1 << 20)));
  let r = await R.run({ script: "const a = 1;\nconst b = ;\n" });
  assert.equal(r.ok, false); assert.equal(r.error.phase, "syntax");
  r = await R.run({ script: "print(1)\n\n\nnull.x\n" });
  assert.equal(r.error.phase, "runtime"); assert.equal(r.error.line, 4); assert.deepEqual(r.log.slice(0, 1), ["1"]);
  r = await R.run({ script: "print('hi')" });
  assert.equal(r.error.phase, "result");
  for (const bad of [null, {}, { script: "" }, { script: 3 }, { script: "x", printer: 3 }, { script: "x".repeat(30000) }]) {
    r = await R.run(bad); assert.equal(r.error.phase, "request", JSON.stringify(bad).slice(0, 40));
  }
  const s = makeScriptStore(memFs(1 << 20)); put(s, "broken", "\n\nundefinedThing();\n");
  r = await runner(s).run({ script: 'const x = await load("broken/y");' });
  assert.equal(r.error.phase, "library"); assert.equal(r.error.script, "broken"); assert.match(r.error.message, /line 3/);
  assert.equal(errorInfo(new SyntaxError("x"), "runtime").phase, "syntax");
});
await t("http-body: CORS allow-list", () => {
  assert.ok(corsAllowed("http://localhost:8000")); assert.ok(corsAllowed("http://127.0.0.1"));
  assert.ok(!corsAllowed("http://evil.example")); assert.ok(!corsAllowed("https://localhost.evil.example"));
  assert.ok(!corsAllowed(undefined));
  assert.ok(corsAllowed("https://richardpotthoff.github.io", "https://richardpotthoff.github.io, http://x"));
  assert.ok(corsAllowed("http://any", "*"));
  assert.deepEqual(cors("http://localhost:8000"), [["access-control-allow-origin", "http://localhost:8000"], ["vary", "origin"]]);
  assert.equal(cors("http://evil.example"), null);
});
await t("http-body: body route (chunks, 411 / 413, async result, errors)", async () => {
  const fake = (headers, body, opts, chunk = 5) => new Promise((resolve) => {
    const r = bodyRoute({ headers: new Map(Object.entries(headers)) }, opts);
    const data = enc(body); let p = 0, out = "", resp = { headers: new Map(), status: 200 };
    const conn = {
      route: r,
      read(c) { const n = Math.min(c, data.length - p); if (!n) return; const b = data.slice(p, p + n).buffer; p += n; return b; },
      write(v) { out += new TextDecoder().decode(v); },
      respond(x) { resp = x; for (let i = 0; i < 100 && out.length < Number(x.headers.get("content-length")); i++) r.onWritable.call(conn, 3); resolve({ status: x.status, body: JSON.parse(out) }); },
    };
    while (p < data.length) r.onReadable.call(conn, Math.min(chunk, data.length - p));
    r.onResponse.call(conn, resp);
  });
  const got = [];
  const opts = { maxBytes: 100, begin: (len) => ({ chunk: (v) => got.push(v.length), end: () => Promise.resolve({ body: { len, n: got.length } }) }) };
  assert.deepEqual(await fake({ "content-length": "12" }, "hello world!", opts), { status: 200, body: { len: 12, n: 3 } });
  assert.equal((await fake({}, "", opts)).status, 411);
  assert.equal((await fake({ "content-length": "200" }, "x".repeat(200), opts)).status, 413);
  const e = new Error("busy"); e.status = 409;
  assert.deepEqual(await fake({ "content-length": "2" }, "{}", { maxBytes: 9, begin() { throw e; } }), { status: 409, body: { ok: false, error: "busy" } });
  assert.equal((await fake({ "content-length": "2" }, "{}", { maxBytes: 9, begin: () => ({ chunk() {}, end: () => Promise.reject(e) }) })).status, 409);
});
await t("v94 memory: compileNeed, 'invalid script' is out of memory, pre-check refusals (job and library)", async () => {
  // the 32-bit xst measurements behind the estimate (arena + code) stay below it
  for (const [chars, used] of [[1270, 32768 + 2071], [2560, 49152 + 3149], [2968, 61440 + 4036]]) {
    assert.ok(compileNeed(chars) >= used, chars + " chars");
    assert.ok(compileNeed(chars) < used * 1.3, chars + " chars: not wildly over");
  }
  const oom = new SyntaxError("invalid script");
  assert.equal(errorInfo(oom, "runtime").phase, "memory");
  assert.match(errorInfo(oom, "runtime").message, /out of memory while compiling/);
  assert.equal(errorInfo(new SyntaxError("missing expression"), "runtime").phase, "syntax");
  assert.deepEqual(memoryError("m", { need: 1, message: "x", phase: "y" }), { need: 1, phase: "memory", name: "RangeError", message: "m" });
  const fs = memFs(1 << 20), st = makeScriptStore(fs);
  const { lib, job } = splitDuck();
  put(st, "duck", lib);
  const seen = [];
  const check = (refuse) => (chars, what) => { seen.push(what + ":" + chars); return refuse.test(what) ? { message: "no room for " + what, need: compileNeed(chars), free: 1000 } : null; };
  let r = await makeJobRunner({ DrawingRepl, printerDefaults, store: st, memCheck: check(/^job/) }).run({ script: job });
  assert.equal(r.ok, false);
  assert.equal(r.error.phase, "memory");
  assert.equal(r.error.message, "no room for job");
  assert.equal(r.error.free, 1000);
  seen.length = 0;
  r = await makeJobRunner({ DrawingRepl, printerDefaults, store: st, memCheck: check(/^device/) }).run({ script: job });
  assert.equal(r.ok, false);
  assert.equal(r.error.phase, "memory", JSON.stringify(r.error));
  assert.equal(r.error.message, "no room for device script duck");
  assert.deepEqual(seen, ["job:" + job.length, "device script duck:" + lib.length]);
  r = await makeJobRunner({ DrawingRepl, printerDefaults, store: st, memCheck: check(/^$/) }).run({ script: job });
  assert.equal(r.ok, true);
});
await t("v94 G-code store: .gcode names beside .js scripts, single file, sizes", () => {
  const fs = memFs(1 << 22), scripts = makeScriptStore(fs), g = makeScriptStore(fs, { ext: ".gcode", maxScript: 3 << 20, single: true });
  put(scripts, "duck", "x");
  put(g, "a.gcode", "G1 X1\n");
  assert.deepEqual(g.list(), [{ name: "a", size: 6 }]);
  assert.deepEqual(scripts.list(), [{ name: "duck", size: 1 }]);
  assert.equal(g.file("a.gcode"), "a.gcode");
  assert.equal(g.name("dir/b.GCODE"), "dir/b");
  put(g, "b", "G1 X2\n");                         // single: the other file goes
  assert.deepEqual(g.list(), [{ name: "b", size: 6 }]);
  assert.deepEqual(scripts.list(), [{ name: "duck", size: 1 }]);
  assert.throws(() => g.begin("c", 4 << 20), /file too large/);
  assert.equal(nameOf("a.gcode"), null);            // the script store does not see G-code
  assert.equal(nameOf("a.js", ".gcode"), null);
});
console.log(`job: all ${n} tests passed`);

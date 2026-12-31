#!/usr/bin/env node
// v92 unit tests (Node; no Moddable): script-store.js (names, streaming upload, limits, replace, delete) over an
// in-memory fs, job-runner.js (the app's SPINE_PRINT_SCRIPT as a job -> the duck, checksum a3f28c7a under V8 (v107k; before: 667f07fc); syntax /
// runtime / library / request errors; v107l load(): device scripts and Examples, once per job, cycles; print to the console),
// job-cursor.js (the generator cursor) and http-body.js (CORS, body route).
//   node host/test-job.js
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DrawingRepl } from "../../es6/drawing-repl.js";
// Standalone duck fixture (preserves exact V8 checksum a3f28c7a regression test after v108i Examples reorg)
const SPINE_PRINT_SCRIPT = `const { seq, seg, biarc, scale, placeat, deg } = await load("blocks");
const { cookieCutter, brickPreview, printInfo } = await load("brickwork");
// the cutter outline: duck (closed, CCW)
const duckData = [
  [94 / 6, 94 * deg], [5, -90 * deg], [5, 20 * deg], [3, 170 * deg],
  [2, -20 * deg], [3, -90 * deg], [15, 220 * deg], [5.4, -135 * deg],
  [13.297, 25 * deg], [3, -80 * deg], [4, 160 * deg],
];
const open = seq(...duckData.map((s) => seg(...s)));
const closed = seq(open, biarc(open.interface(), [0, 0, 0]));
const duck = scale(closed, Math.sqrt(2000 / Math.abs(closed.area())));
const DuckCutter = (o = {}) => cookieCutter(duck, { area: 2000, ...o });
const cutter = DuckCutter({ area: 2000, hs: 5, H: 10, hl: 0.2 });
const job = placeat([100, 100, 0], cutter);
return {
  name: "cutter", DuckCutter, duckOutline: duck, block: cutter,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => job, render3D: (ui, p) => ui.show3D(job, p),
  render2D: (ui) => { ui.show(cutter.outline, { name: "duck", stroke: "ink" }); ui.show(brickPreview(cutter.cross, cutter.opts), { width: 0.05 }); },
  info: (p) => printInfo(job, p),
};`;
import { printerDefaults } from "../../es6/gcode.js";
import { gcodeRing, DONE } from "../../es6-cb/gcode-ring.js";
import { makeJobRunner, errorInfo, compileNeed, memoryError } from "../job-runner.js";
import { jobCursor } from "../job-cursor.js";
import { makeScriptStore, scriptName, fileOf, nameOf } from "../script-store.js";
import { corsAllowed, cors, bodyRoute } from "../http-body.js";

ArrayBuffer.fromString ??= (s) => { const b = new TextEncoder().encode(s); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
String.fromArrayBuffer ??= (b) => new TextDecoder().decode(b);
let n = 0;
const only = process.argv.indexOf("--only");
const selected = only >= 0 ? process.argv[only + 1] : null;
const t = async (name, f) => { if (selected && !name.includes(selected)) return; await f(); n++; console.log("ok  ", name); };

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
  const jc = jobCursor(r.block);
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
    lib: SPINE_PRINT_SCRIPT.slice(0, b) + 'print("duck library: area", Math.abs(duck.area()).toFixed(0));\nreturn { outline: duck };\n',
    job: SPINE_PRINT_SCRIPT.slice(0, a) + 'const { outline: duck } = await load("duck");\n' + SPINE_PRINT_SCRIPT.slice(b),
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
await t("job: the app's spine example -> duck, generator cursor, V8 checksum a3f28c7a", async () => {
  const r = await runner(null).run({ script: SPINE_PRINT_SCRIPT });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.via, "print3D");
  assert.deepEqual(drain(r), { kind: "generator", bytes: 1132413, lines: 35075, fnv: "a3f28c7a" });
});
await t("job: job.printer + result.printer reach print3D(p)", async () => {
  const r = await runner(null).run({ script: 'const { seq, seg, turn, deg } = await load("blocks");\nreturn { printer: { feed: 600 }, print3D: (p) => seq(seg(10), turn(90 * deg), seg(10)) };', printer: { filamentDiameter: 2.85 } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.printer.filamentDiameter, 2.85);
  assert.equal(r.printer.feed, 600);
  assert.equal(drain(r).kind, "generator");
});
await t("job: device library script (v107l load = import), print goes to the console", async () => {
  const fs = memFs(1 << 20), s = makeScriptStore(fs);
  const { lib, job } = splitDuck();
  put(s, "duck", lib);
  const logged = [];
  const r = await makeJobRunner({ DrawingRepl, printerDefaults, store: s, log: (m) => logged.push(m) }).run({ script: job });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.deepEqual(r.devScripts, ["duck"]);
  assert.ok(logged.includes("print: duck library: area 2000"), JSON.stringify(logged));
  assert.equal(drain(r).fnv, "a3f28c7a");
});
await t("job: load() runs a script once per job; Examples from flash; only load and print are globals", async () => {
  const s = makeScriptStore(memFs(1 << 20));
  put(s, "lib/n", 'print("lib ran");\nreturn { k: 7 };\n');
  let r = await runner(s).run({ script: 'const a = await load("lib/n"), b = await load("lib/n");\nprint(a === b, a.k, typeof ui, typeof seq, typeof store, typeof show3D);\nconst { HotendPrimer } = await load("Examples/CookieCutters/mixedPlate");\nconst { placeat } = await load("blocks");\nreturn { print3D: () => placeat([100, 100, 0], new HotendPrimer(7, 1, 4)) };' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.deepEqual(r.log.filter((l) => !l.startsWith("ok")), ["lib ran", "true 7 undefined undefined undefined undefined"]);
  assert.deepEqual(r.devScripts, ["lib/n", "Examples/CookieCutters/Outlines/duck", "Examples/CookieCutters/Outlines/star", "Examples/CookieCutters/CrossSections/standard", "Examples/PrinterTests/hotendPrimer", "Examples/CookieCutters/mixedPlate"]);
  put(s, "cyc/a", 'return await load("cyc/b");');
  put(s, "cyc/b", 'return await load("cyc/a");');
  r = await runner(s).run({ script: 'await load("cyc/a");' });
  assert.equal(r.error.phase, "library"); assert.equal(r.error.message, "load cycle: cyc/a → cyc/b → cyc/a");
  r = await runner(s).run({ script: 'await load("nope");' });
  assert.equal(r.error.phase, "library"); assert.match(r.error.message, /no library, Example or script/);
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
  r = await runner(s).run({ script: 'const x = await load("broken");' });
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
  // v95: the app served from the board itself (http://10.0.0.39/app/) sends Origin http://10.0.0.39
  assert.ok(corsAllowed("http://10.0.0.39", "", "10.0.0.39"));
  assert.ok(corsAllowed("http://10.0.0.39", "", "10.0.0.39:80"));     // Host header with the port
  assert.ok(corsAllowed("http://10.0.0.39", undefined, undefined, "10.0.0.39"));   // the board's own IP
  assert.ok(!corsAllowed("http://evil.example", "", "10.0.0.39", "10.0.0.39"));
  assert.ok(!corsAllowed("http://10.0.0.39", "", undefined, undefined));
  assert.deepEqual(cors("http://10.0.0.39", "", "10.0.0.39"), [["access-control-allow-origin", "http://10.0.0.39"], ["vary", "origin"]]);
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
await t("job: Tripod compile-only fixture builds and streams G-code (v118g)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "job-tripod-"));
  let j;
  try {
    execFileSync("python3", [join(dirname(fileURLToPath(import.meta.url)), "job-fixtures.py"), dir]);
    j = JSON.parse(readFileSync(join(dir, "job-tripod.json"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(j.start, false);
  assert.ok(j.script.length <= 24576);
  const r = await runner(null).run(j);
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.via, "print3D");
  const jc = jobCursor(r.block);
  jc.reset();
  const g = gcodeRing(r.printer, jc.cursor, { next: jc.next, now: Date.now });
  let text = "";
  while (g.lines < 100) {
    const st = g.produce(Date.now() + 1000);
    let k = g.ready();
    while (k > 0) {
      const pos = g.pos(), m = Math.min(k, g.R - pos);
      text += Buffer.from(g.buf.subarray(pos, pos + m)).toString("latin1");
      g.consume(m); k -= m;
    }
    if (st === DONE) break;
  }
  assert.ok(g.lines >= 100);
  assert.match(text, /G1 .*E/);
});
console.log(`job: all ${n} tests passed`);

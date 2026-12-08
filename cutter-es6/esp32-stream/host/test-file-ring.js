#!/usr/bin/env node
// v94 unit tests (Node; no Moddable): file-ring.js, the gcodeRing over a stored G-code file (PUT /gcode).
//   - the app's spine example as G-code text (gcodeRing bytes, V8 checksum 6b7c6f19) read back through fileRing
//     in odd read / consume sizes: same bytes, same line count, line ends, last Z
//   - the same file through uart-stream.js in paced mode with a fake port that answers "ok" per line
//   - edge cases: no final newline, CRLF, empty file, tiny ring line table
//   node host/test-file-ring.js
import assert from "node:assert/strict";
import { DrawingRepl, SPINE_PRINT_SCRIPT } from "../../es6/drawing-repl.js";
import { printerDefaults } from "../../es6/gcode.js";
import { cutterCbState } from "../../es6-cb/cutter-cb.js";
import { cutterCursor, cursorReset, cursorNext } from "../../es6-cb/cutter-cursor.js";
import * as GR from "../../es6-cb/gcode-ring.js";
import { uartStream } from "../../es6-cb/uart-stream.js";
import { makeJobRunner } from "../job-runner.js";
import { jobCursor } from "../job-cursor.js";
import * as FR from "../file-ring.js";

let n = 0;
const t = async (name, f) => { await f(); n++; console.log("ok  ", name); };
const fnv = (bytes) => { let h = 0x811c9dc5; for (const b of bytes) h = Math.imul(h ^ b, 16777619) >>> 0; return h.toString(16).padStart(8, "0"); };
const enc = (s) => new TextEncoder().encode(s);
/** a reader over bytes whose read(n) returns at most `cap` bytes per call (like a short read) */
function memReader(bytes, cap = Infinity) {
  let pos = 0, closed = 0;
  return {
    size: bytes.length,
    read(k) { const m = Math.min(k, cap, bytes.length - pos); const b = bytes.slice(pos, pos + m); pos += m; return b.buffer; },
    close() { closed++; },
    get closed() { return closed; },
  };
}
/** run a ring to the end with pseudo-random consume steps; returns {bytes, lines, ring} */
function drain(g, seed = 1) {
  const out = [];
  let x = seed;
  const rnd = (m) => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return 1 + (x >>> 8) % m; };
  for (let guard = 0; guard < 1e7; guard++) {
    const st = g.produce(Date.now() + 50);
    let k = Math.min(g.ready(), rnd(300));
    while (k > 0) {
      const pos = g.pos(), m = Math.min(k, g.R - pos);
      for (let i = 0; i < m; i++) out.push(g.buf[pos + i]);
      g.consume(m); k -= m;
    }
    if (st === GR.DONE && g.ready() === 0) break;
  }
  return Uint8Array.from(out);
}

// the spine example's G-code, as the app would upload it (gcodeRing = gcodeLines bytes, bench-compare.js)
const job = await makeJobRunner({ DrawingRepl, printerDefaults, log: () => {} }).run({ script: SPINE_PRINT_SCRIPT });
assert.equal(job.ok, true);
const jc = jobCursor(job.block, { cutterCbState, cutterCursor, cursorReset, cursorNext });
jc.reset();
const ref = GR.gcodeRing(job.printer, jc.cursor, { next: jc.next });
const file = drain(ref);
const refZ = ref.z, refLines = ref.lines;

await t("constants match es6-cb/gcode-ring.js", () => {
  assert.deepEqual([FR.CELL, FR.PAUSED_FULL, FR.PAUSED_TIME, FR.DONE], [GR.CELL, GR.PAUSED_FULL, GR.PAUSED_TIME, GR.DONE]);
});
await t("spine example G-code: 1117699 B, 35084 lines, 6b7c6f19 (V8)", () => {
  assert.equal(file.length, 1117699);
  assert.equal(refLines, 35084);
  assert.equal(fnv(file), "6b7c6f19");
});
await t("fileRing returns the file unchanged (odd read / consume sizes, rings 512 / 2048)", () => {
  for (const [ring, cap, chunk, seed] of [[2048, Infinity, 1024, 1], [512, 37, 100, 7], [2048, 1, 1024, 3]]) {
    const r = memReader(file, cap);
    const g = FR.fileRing(r, { ring, chunk });
    const got = drain(g, seed);
    assert.equal(got.length, file.length);
    assert.equal(fnv(got), "6b7c6f19");
    assert.equal(g.lines, refLines);
    assert.equal(g.linesSent, refLines);
    assert.equal(g.lineEnd(refLines - 1), file.length);
    assert.equal(g.done, true);
    assert.equal(r.closed, 1, "reader closed once at the end");
    assert.equal(Math.round(g.z * 1000), Math.round(refZ * 1000));
  }
});
await t("paced uart-stream over fileRing: every line acked, same checksum", async () => {
  const g = FR.fileRing(memReader(file), { ring: 2048 });
  const q = [];
  let st, pendingLines = 0;
  const io = {
    write(pos, k) { for (let i = 0; i < k; i++) if (g.buf[pos + i] === 10) pendingLines++; return k; },
    defer: (fn) => q.push(fn), later: (fn) => q.push(fn), now: () => Date.now(),
  };
  st = uartStream(g, io, { mode: "paced", inflight: 4, hash: true });
  st.start();
  const ok = enc("ok\n");
  for (let i = 0; i < 1e7 && st.state === "running"; i++) {
    if (pendingLines > 0) { pendingLines--; st.readable(ok, ok.length); continue; }
    const fn = q.shift();
    if (fn) fn(); else st.writable(128);
  }
  const s = st.stats();
  assert.equal(s.state, "done");
  assert.equal(s.lines, refLines);
  assert.equal(s.acks, refLines);
  assert.equal(s.fnv, "6b7c6f19");
});
await t("edge cases: no final newline, CRLF, comments, empty file, full line table", () => {
  let g = FR.fileRing(memReader(enc("G1 X1 Y2\nG1 Z0.5 F300")), { ring: 512 });
  assert.equal(new TextDecoder().decode(drain(g)), "G1 X1 Y2\nG1 Z0.5 F300\n");
  assert.equal(g.lines, 2);
  assert.equal(g.z, 0.5);
  const crlf = "; comment Z9\r\nG0 X1 Z2.25 ; Z7\r\nG10 Z3\r\nG1 X2 Y3 Z-0.1\r\n";
  g = FR.fileRing(memReader(enc(crlf)), { ring: 512 });
  assert.equal(new TextDecoder().decode(drain(g)), crlf);
  assert.equal(g.lines, 4);
  assert.equal(g.z, -0.1);
  g = FR.fileRing(memReader(new Uint8Array(0)), { ring: 512 });
  assert.equal(g.produce(Date.now() + 10), GR.DONE);
  assert.equal(g.lines, 0);
  assert.equal(g.done, true);
  const many = enc("G1\n".repeat(1000));
  g = FR.fileRing(memReader(many), { ring: 4096, lines: 16 });
  assert.equal(g.produce(Date.now() + 1000), GR.PAUSED_FULL);   // 15 lines in flight at most
  assert.equal(g.lines, 15);
  assert.equal(drain(g).length, many.length);
  assert.throws(() => FR.fileRing(memReader(many), { ring: 500 }), /multiple of 32/);
});
console.log(`file ring: all ${n} tests passed`);

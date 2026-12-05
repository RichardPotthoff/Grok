// The variants that are compared, timed and measured. None keeps rows or lines.
import { gcodeLines } from "../es6/gcode.js";
import { SpokeMesh } from "../es6/spoke-mesh.js";
import { cutterCbState, cutterArcsCb } from "./cutter-cb.js";
import { SpokeMeshCb } from "./spoke-mesh-cb.js";
import { gcodeSink } from "./gcode-sink.js";
import { gcodeBytes, gcodeBuf, sampler } from "./gcode-bytes.js";
import { LineSplitter } from "./bench-util.js";
import { cutterCursor, cursorNext } from "./cutter-cursor.js";
import { gcodeRing, DONE } from "./gcode-ring.js";
import { buildDuck, buildSpoke } from "./bench-cases.js";

const acc = { n: 0, L: 0, lines: 0, bytes: 0 };
function sumEmit(row) { acc.n++; acc.L += Math.abs(row[0]); }
function onLine(l) { acc.lines++; acc.bytes += l.length + 1; }
// byte sinks that only count (so formatting cost is not mixed with hashing cost)
function putCount(b) { acc.bytes++; }
function flushCount(buf, n) { acc.bytes += n; }
const BUF = new Uint8Array(512);

/** { gen, cb, emitCb(emit), printer } for a case: gen = generator block, cb = callback runner */
export function setup(name) {
  if (name === "duck") {
    const { block, printer } = buildDuck();
    const st = cutterCbState(block);
    return { block, printer, emitCb: (emit) => cutterArcsCb(emit, st), st, cursor: true };
  }
  if (name === "spoke") {
    const { block, printer } = buildSpoke(SpokeMesh);
    const cb = buildSpoke(SpokeMeshCb).block;
    const st = cb.cbState();
    return { block, printer, emitCb: (emit) => cb.arcsCb(emit, st), st };
  }
  throw new Error("case: duck | spoke");
}

/** [name, fn] list; fn returns { n, L } (rows+length, or yields+bytes, or bytes+bytes) */
export function variants(name) {
  const c = setup(name);
  acc.bytes = 0; { const g = gcodeBuf(c.printer, BUF, flushCount); g.begin(); c.emitCb((r) => g.row(r[0], r[1], r[2])); g.end(); }
  const NBYTES = acc.bytes;
  return [
    ["arcs generator", () => { let n = 0, L = 0; for (const a of c.block.arcs()) { n++; L += Math.abs(a[0]); } return { n, L }; }],
    ["arcs callback", () => { acc.n = 0; acc.L = 0; c.emitCb(sumEmit); return { n: acc.n, L: acc.L }; }],
    ["gcode generator (gcodeLines)", () => { let n = 0, L = 0; for (const l of gcodeLines(c.block, c.printer)) { n++; L += l.length + 1; } return { n, L }; }],
    ["gcode callback + gcodeSink", () => {
      acc.lines = 0; acc.bytes = 0;
      const k = gcodeSink(c.printer, onLine); k.begin(); c.emitCb((r) => k.row(r[0], r[1], r[2])); k.end();
      return { n: acc.lines, L: acc.bytes };
    }],
    ["gcode cb + char put (count)", () => {
      acc.bytes = 0;
      const g = gcodeBytes(c.printer, putCount); g.begin(); c.emitCb((r) => g.row(r[0], r[1], r[2])); g.end();
      return { n: acc.bytes, L: acc.bytes };
    }],
    ["gcode cb + buffer 512 (count)", () => {
      acc.bytes = 0;
      const g = gcodeBuf(c.printer, BUF, flushCount); g.begin(); c.emitCb((r) => g.row(r[0], r[1], r[2])); g.end();
      return { n: acc.bytes, L: acc.bytes };
    }],
    // not a G-code variant: NBYTES empty put calls = the call overhead inside "char put"
    ["(ref) put() called once per byte", () => {
      acc.bytes = 0; for (let i = 0; i < NBYTES; i++) putCount(48);
      return { n: acc.bytes, L: acc.bytes };
    }],
    // not a G-code variant: the sampling / extrusion / pose arithmetic every emitter shares, output discarded
    ["(ref) sampling only, no output", () => {
      acc.lines = 0;
      const g = sampler(c.printer, () => { acc.lines++; }); c.emitCb((r) => g.row(r[0], r[1], r[2]));
      return { n: acc.lines, L: acc.lines };
    }],
    ["gcode cb + buffer 512, digit loop (count)", () => {
      acc.bytes = 0;
      const g = gcodeBuf(c.printer, BUF, flushCount, { loop: true }); g.begin(); c.emitCb((r) => g.row(r[0], r[1], r[2])); g.end();
      return { n: acc.bytes, L: acc.bytes };
    }],
    // streaming producer (esp32-stream): pull cursor + resumable sampler + 2 KB ring, consumer takes everything
    ["gcode cursor + ring 2048 (count)", () => {
      if (!c.cursor) return { n: 0, L: 0 };
      const g = gcodeRing(c.printer, cutterCursor(c.st), { ring: 2048 });
      let r;
      do { r = g.produce(Infinity); g.consume(g.ready()); } while (r !== DONE);
      return { n: g.consumed, L: g.consumed };
    }],
  ];
}

/** every G-code line of a variant ("gen" | "cb" | "put" | "buf" | "bufloop" | "ring", ring: duck only) to out(line) */
export function gcodeTo(name, kind, out) {
  const c = setup(name);
  if (kind === "ring") {   // pull cursor + ring, consumed in odd-sized pieces, producer stopped every few lines
    const ls = new LineSplitter(out);
    let t = 0; const now = () => t++;
    const g = gcodeRing(c.printer, cutterCursor(c.st), { ring: 512, now });
    let r;
    do {
      r = g.produce(t + 3);
      while (g.ready() > 0) { const p = g.pos(); const k = Math.min(29, g.ready(), g.R - p); for (let i = 0; i < k; i++) ls.put(g.buf[p + i]); g.consume(k); }
    } while (r !== DONE);
    return;
  }
  if (kind === "gen") { for (const l of gcodeLines(c.block, c.printer)) out(l); return; }
  if (kind === "put" || kind === "buf" || kind === "bufloop") {
    const ls = new LineSplitter(out);
    const g = kind === "put" ? gcodeBytes(c.printer, (b) => ls.put(b)) : gcodeBuf(c.printer, new Uint8Array(256), (b, n) => ls.flush(b, n), { loop: kind === "bufloop" });
    g.begin(); c.emitCb((r) => g.row(r[0], r[1], r[2])); g.end();
    return;
  }
  const k = gcodeSink(c.printer, out); k.begin(); c.emitCb((r) => k.row(r[0], r[1], r[2])); k.end();
}

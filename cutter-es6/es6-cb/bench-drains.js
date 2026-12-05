// The variants that are compared, timed and measured. None keeps rows or lines.
import { gcodeLines } from "../es6/gcode.js";
import { SpokeMesh } from "../es6/spoke-mesh.js";
import { cutterCbState, cutterArcsCb } from "./cutter-cb.js";
import { SpokeMeshCb } from "./spoke-mesh-cb.js";
import { gcodeSink } from "./gcode-sink.js";
import { buildDuck, buildSpoke } from "./bench-cases.js";

const acc = { n: 0, L: 0, lines: 0, bytes: 0 };
function sumEmit(row) { acc.n++; acc.L += Math.abs(row[0]); }
function onLine(l) { acc.lines++; acc.bytes += l.length + 1; }

/** { gen, cb, emitCb(emit), printer } for a case: gen = generator block, cb = callback runner */
export function setup(name) {
  if (name === "duck") {
    const { block, printer } = buildDuck();
    const st = cutterCbState(block);
    return { block, printer, emitCb: (emit) => cutterArcsCb(emit, st), st };
  }
  if (name === "spoke") {
    const { block, printer } = buildSpoke(SpokeMesh);
    const cb = buildSpoke(SpokeMeshCb).block;
    const st = cb.cbState();
    return { block, printer, emitCb: (emit) => cb.arcsCb(emit, st), st };
  }
  throw new Error("case: duck | spoke");
}

/** [name, fn] list; fn returns { n, L } (rows+length, or yields+bytes) */
export function variants(name) {
  const c = setup(name);
  return [
    ["arcs generator", () => { let n = 0, L = 0; for (const a of c.block.arcs()) { n++; L += Math.abs(a[0]); } return { n, L }; }],
    ["arcs callback", () => { acc.n = 0; acc.L = 0; c.emitCb(sumEmit); return { n: acc.n, L: acc.L }; }],
    ["gcode generator (gcodeLines)", () => { let n = 0, L = 0; for (const l of gcodeLines(c.block, c.printer)) { n++; L += l.length + 1; } return { n, L }; }],
    ["gcode callback + gcodeSink", () => {
      acc.lines = 0; acc.bytes = 0;
      const k = gcodeSink(c.printer, onLine); k.begin(); c.emitCb((r) => k.row(r[0], r[1], r[2])); k.end();
      return { n: acc.lines, L: acc.bytes };
    }],
  ];
}

/** every G-code line of a variant ("gen" | "cb") to out(line) */
export function gcodeTo(name, kind, out) {
  const c = setup(name);
  if (kind === "gen") { for (const l of gcodeLines(c.block, c.printer)) out(l); return; }
  const k = gcodeSink(c.printer, out); k.begin(); c.emitCb((r) => k.row(r[0], r[1], r[2])); k.end();
}

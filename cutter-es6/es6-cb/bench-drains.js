// Drain helpers for the bench / streaming logic tests (v107i: generator path only; the callback drains are gone).
import { gcodeLines } from "../es6/gcode.js";
import { SpokeMesh } from "../es6/spoke-mesh.js";
import { LineSplitter } from "./bench-util.js";
import { jobCursor } from "../esp32-stream/job-cursor.js";
import { gcodeRing, DONE } from "./gcode-ring.js";
import { buildDuck, buildSpoke } from "./bench-cases.js";

/** { block, printer } for a case: "duck" (Examples/duckCookieCutter) or "spoke" (spokeCam) */
export function setup(name) {
  if (name === "duck") {
    const { block, printer } = buildDuck();
    return { block, printer };
  }
  if (name === "spoke") {
    const { block, printer } = buildSpoke(SpokeMesh);
    return { block, printer };
  }
  throw new Error("case: duck | spoke");
}

/** every G-code line of a variant ("gen" = gcodeLines | "ring" = job cursor + gcode-ring) to out(line) */
export function gcodeTo(name, kind, out) {
  const c = setup(name);
  if (kind === "ring") {   // pull cursor + ring, consumed in odd-sized pieces, producer stopped every few lines
    const ls = new LineSplitter(out);
    let t = 0; const now = () => t++;
    const jc = jobCursor(c.block); jc.reset();
    const g = gcodeRing(c.printer, jc.cursor, { ring: 512, now, next: jc.next });
    let r;
    do {
      r = g.produce(t + 3);
      while (g.ready() > 0) { const p = g.pos(); const k = Math.min(29, g.ready(), g.R - p); for (let i = 0; i < k; i++) ls.put(g.buf[p + i]); g.consume(k); }
    } while (r !== DONE);
    return;
  }
  if (kind === "gen") { for (const l of gcodeLines(c.block, c.printer)) out(l); return; }
  throw new Error("kind: gen | ring");
}

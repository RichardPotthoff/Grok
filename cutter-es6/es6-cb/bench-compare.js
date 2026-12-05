// Equality checks, one engine: arc rows generator vs callback (Object.is on s, dθ and the extra fields),
// a second callback drain, early stop, and the G-code checksum of gcodeLines vs callback + gcodeSink
// vs the byte emitters (gcode-bytes.js, per-char put and buffer).
//   node bench-compare.js [duck|spoke]      xst: see run-xs.sh
import { setup, gcodeTo } from "./bench-drains.js";
import { print, args, Hasher } from "./bench-util.js";
import { cutterCursor, cursorNext } from "./cutter-cursor.js";
const KEYS = ["width", "dw", "hl", "dhl", "dz", "z", "speed"];
const copy = (r) => { const e = r[2] || {}; const o = [r[0], r[1]]; for (const k of KEYS) o.push(e[k]); return o; };
for (const name of (args.length ? args : ["duck", "spoke"])) {
  const c = setup(name);
  const A = []; for (const r of c.block.arcs()) A.push(copy(r));
  const B = []; c.emitCb((r) => { B.push(copy(r)); });
  let same = 0, first = -1;
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    if (A[i].every((v, j) => Object.is(v, B[i][j]))) same++; else if (first < 0) first = i;
  }
  const B2 = []; c.emitCb((r) => { B2.push(copy(r)); });
  const again = B2.length === B.length && B2.every((r, i) => r.every((v, j) => Object.is(v, B[i][j])));
  let k = 0; c.emitCb(() => ++k < 100);
  // pull cursor (cutter jobs only): same rows, twice
  let cursorRows = null, cursorSame = null, hr = null;
  if (c.cursor) {
    const cu = cutterCursor(c.st); cursorSame = 0; cursorRows = 0;
    for (let r; (r = cursorNext(cu)) !== null; cursorRows++) {
      const x = copy(r);
      if (cursorRows < B.length && x.every((v, j) => Object.is(v, B[cursorRows][j]))) cursorSame++;
    }
    hr = new Hasher(); gcodeTo(name, "ring", (l) => hr.add(l));
  }
  let L = 0; for (const r of A) L += Math.abs(r[0]);
  const hg = new Hasher(), hc = new Hasher();
  gcodeTo(name, "gen", (l) => hg.add(l)); gcodeTo(name, "cb", (l) => hc.add(l));
  const hp = new Hasher(), hb = new Hasher(), hl = new Hasher(); gcodeTo(name, "put", (l) => hp.add(l)); gcodeTo(name, "buf", (l) => hb.add(l)); gcodeTo(name, "bufloop", (l) => hl.add(l));
  const ok = same === A.length && A.length === B.length && again && hg.h === hc.h && hg.h === hp.h && hg.h === hb.h && hg.h === hl.h && hg.bytes === hp.bytes && hg.bytes === hb.bytes
    && (!c.cursor || (cursorRows === B.length && cursorSame === B.length && hr.h === hg.h && hr.bytes === hg.bytes));
  print(JSON.stringify({ case: name, ok, rowsGen: A.length, rowsCb: B.length, bitIdenticalRows: same, firstDiff: first,
    secondDrainIdentical: again, earlyStopAt100: k, cursorRows, cursorBitIdentical: cursorSame, length: +L.toFixed(6),
    gcode: { gen: [hg.hex(), hg.lines, hg.bytes], cb: [hc.hex(), hc.lines, hc.bytes], put: [hp.hex(), hp.lines, hp.bytes], buf: [hb.hex(), hb.lines, hb.bytes], bufLoop: [hl.hex(), hl.lines, hl.bytes], ring: hr ? [hr.hex(), hr.lines, hr.bytes] : undefined } }));
}

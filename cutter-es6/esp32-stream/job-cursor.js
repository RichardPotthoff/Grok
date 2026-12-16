/**
 * Row source for gcodeRing (v92) for ANY Block a job script produces.
 *
 *   - stack(spine, blade) / spineWithBlade / SpineBrickwork / Helix (optionally inside arrange/place), the cookie cutters:
 *     es6-cb/cutter-cb + cutter-cursor, allocation-free per row (bit-identical rows, bench-compare.js);
 *   - everything else: the block's own generator `block.arcs()` (allocates per row in XS, so the GC runs
 *     during the stream; same rows as gcodeLines in the browser).
 * Dependencies are injected (module specifiers differ between the firmware and Node).
 *
 *   const jc = jobCursor(block, { cutterCbState, cutterCursor, cursorReset, cursorNext });
 *   jc.reset(); gcodeRing(printer, jc.cursor, { next: jc.next, ... })
 */
/** v107h: drop stack(...).outline / .cross (extra fields set by cookieCutter; printing never reads them). */
function releaseStacks(b) {
  if (!b || typeof b !== "object") return;
  if (b.type === "placeat") releaseStacks(b.of);
  else if (b.type === "seq") for (const k of b.items) releaseStacks(k);
  else if (b.type === "stack") { b.outline = null; b.cross = null; }
}

export function jobCursor(block, deps) {
  if (!block || typeof block.arcs !== "function") throw new TypeError("not a block (no arcs())");
  let why = "";
  try {
    const st = deps.cutterCbState(block);
    const c = deps.cutterCursor(st);
    // v97: printing needs only what cutterCbState captured (outline S/T/C, the helix rows); let the outline
    // trees go so the GC can free them before the stream starts. v107h: the spine keeps its cross-section
    // block (the beads are scanned from it on the fly), and stack(...).outline / .cross (cookieCutter) are
    // released too: they held the same trees, so the v97 release freed nothing.
    for (const op of st.ops) {
      if (op.sp) op.sp.outline = null;
      if (op.hx) op.hx.outline = null;
    }
    releaseStacks(block);
    return { kind: "cutter-cb", cursor: c, next: deps.cursorNext, reset() { deps.cursorReset(c); } };
  } catch (e) {
    why = String(e && e.message ? e.message : e);
    if (!/unsupported/.test(why)) throw e;
  }
  const g = { it: null };
  return {
    kind: "generator",
    cursor: g,
    next(c) {
      const r = c.it.next();
      return r.done ? null : r.value;
    },
    reset() { g.it = block.arcs(); },
  };
}

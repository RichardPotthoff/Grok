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
export function jobCursor(block, deps) {
  if (!block || typeof block.arcs !== "function") throw new TypeError("not a block (no arcs())");
  let why = "";
  try {
    const st = deps.cutterCbState(block);
    const c = deps.cutterCursor(st);
    // v97: printing needs only the tables cutterCbState captured (outline S/T/C, the flat cross-section,
    // the helix rows); let the block trees go so the GC can free them before the stream starts
    for (const op of st.ops) {
      if (op.sp) { op.sp.outline = null; op.sp.cross = null; }
      if (op.hx) op.hx.outline = null;
    }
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

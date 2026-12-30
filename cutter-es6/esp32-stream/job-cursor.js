/**
 * Row source for gcodeRing (v92) for ANY Block a job script produces: the block's own generator `block.arcs()`
 * (the same rows as gcodeLines in the browser).
 * v107i: the cutter-cb / cutter-cursor callback path (and its "unsupported block" fallback) is gone; every job
 * streams through this generator cursor.
 *
 *   const jc = jobCursor(block);
 *   jc.reset(); gcodeRing(printer, jc.cursor, { next: jc.next, ... })
 */
/** v107h: drop stack(...).outline / .cross (extra fields set by cookieCutter; printing never reads them). */
function releaseStacks(b) {
  if (!b || typeof b !== "object") return;
  if (b.type === "placeat") releaseStacks(b.of);
  else if (b.type === "seq") for (const k of b.items) releaseStacks(k);
  else if (b.type === "stack") { b.outline = null; b.cross = null; }
}

export function jobCursor(block) {
  if (!block || typeof block.arcs !== "function") throw new TypeError("not a block (no arcs())");
  releaseStacks(block);
  const g = { it: null };
  return {
    kind: "generator",
    cursor: g,
    next(c) {
      const r = c.it.next();
      if (r.done) { c.it = null; return null; }   // v118i: XS keeps a finished generator's frame until the generator is unreachable
      return r.value;
    },
    reset() { g.it = block.arcs(); },
  };
}

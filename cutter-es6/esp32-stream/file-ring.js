/**
 * v94: a gcodeRing (es6-cb/gcode-ring.js) whose bytes come from a G-code file instead of arc rows: the G-code the
 * app generated and uploaded to the flash store (PUT /gcode/<name>.gcode, gcode-store.js), streamed by the same
 * uart-stream.js (free or paced) as a job compiled on the board. Nothing is compiled or built in XS, so a file of
 * any size streams with a few KB of heap (the ring, one read buffer at a time).
 *
 *   const g = fileRing(reader, { ring: 2048, now: ms });   // reader: {size, read(n) -> ArrayBuffer, close?()}
 *                                                          (sequential reads; close() when the file is complete)
 *   same interface as gcodeRing: produce(deadline) -> PAUSED_FULL | PAUSED_TIME | DONE, ready(), free(), pos(),
 *   consume(k), lineEnd(i), produced, consumed, lines, linesSent, done, z, R, buf
 *
 * The bytes are the file's bytes, unchanged (comments and blank lines too: a host that answers "ok" to every
 * line, like printer_sim.py and Marlin for comment-only lines, keeps paced mode in step); a last line without
 * "\n" gets one. `z` is the last Z of a G0 / G1 line seen so far (for the Printer panel).
 * Ring layout as in gcodeRing: R bytes, the consumer reads [0, R) in 32-byte cells; lines may wrap.
 */
// the values of es6-cb/gcode-ring.js (CELL, PAUSED_FULL, PAUSED_TIME, DONE); host/test-file-ring.js checks they match.
// Not imported, so that Node can load this file as is (the firmware's module specifiers differ from Node's).
export const CELL = 32, PAUSED_FULL = 1, PAUSED_TIME = 2, DONE = 3;

export function fileRing(reader, opts) {
  const R = (opts && opts.ring) || 2048;
  if (R % CELL || R < 512) throw new RangeError("fileRing: ring must be a multiple of 32, >= 512");
  const LN = (opts && opts.lines) || 256, LM = LN - 1;
  if (LN & LM) throw new RangeError("fileRing: lines must be a power of two");
  const now = (opts && opts.now) || Date.now;
  const chunkBytes = (opts && opts.chunk) || 1024;
  const size = reader.size;
  const buf = new Uint8Array(R);
  const ends = new Float64Array(LN);
  let w = 0, W = 0, Rd = 0, lw = 0, lsent = 0, fileDone = size === 0, end = false, last = 10;
  let chunk = null, cp = 0, cl = 0, got = 0;
  // z: a tiny scanner for " Z<number>" on lines that start with G0 / G1
  let col = 0, isMove = false, zState = 0, zText = "", z = 0;
  function scan(b) {
    if (b === 10) { if (zState === 2 && zText) z = Number(zText); col = 0; isMove = false; zState = 0; zText = ""; return; }
    if (col === 0) isMove = b === 71;                         // 'G'
    else if (col === 1 && isMove) isMove = b === 48 || b === 49;   // '0' / '1'
    else if (col === 2 && isMove) { isMove = b === 32 || b === 9; zState = 1; }   // a separator, not G10 / G17 ...
    else if (isMove) {
      if (zState === 2) {
        if ((b >= 48 && b <= 57) || b === 46 || b === 45) zText += String.fromCharCode(b);
        else { if (zText) z = Number(zText); zState = 3; }
      } else if (b === 59) { isMove = false; }                // ';' comment
      else if (zState === 0 && (b === 32 || b === 9)) zState = 1;
      else if (zState === 1 && (b === 90 || b === 122)) { zState = 2; zText = ""; }   // 'Z' / 'z'
      else if (zState === 1) zState = 0;
    }
    col++;
  }
  const put = (b) => {
    buf[w] = b; w = w + 1 === R ? 0 : w + 1; W++;
    last = b;
    scan(b);
    if (b === 10) { ends[lw & LM] = W; lw++; }
  };
  return {
    R, buf,
    produce(deadline) {
      let n = 0;
      for (;;) {
        if (end) return DONE;
        if (R - (W - Rd) < 1 || lw - lsent >= LM) return PAUSED_FULL;
        if (cp === cl) {
          if (fileDone || got >= size) {
            fileDone = true;
            if (last !== 10) { put(10); continue; }
            end = true;
            if (reader.close) reader.close();
            return DONE;
          }
          if (n > 0 && now() >= deadline) return PAUSED_TIME;
          const k = Math.min(chunkBytes, size - got);
          chunk = new Uint8Array(reader.read(k));
          cl = chunk.length; cp = 0; got += cl;
          if (!cl) { fileDone = true; continue; }
        }
        // copy what fits: up to the ring's room, the end of this chunk, and a free line slot
        let room = R - (W - Rd);
        while (cp < cl && room > 0) {
          const b = chunk[cp++];
          put(b); room--;
          if (b === 10 && lw - lsent >= LM) break;
        }
        if (++n % 4 === 0 && now() >= deadline && !(cp === cl && got >= size)) return PAUSED_TIME;
      }
    },
    get done() { return end; },
    ready() { return W - Rd; },
    free() { return R - (W - Rd); },
    pos() { return Rd % R; },
    consume(k) {
      Rd += k;
      while (lsent < lw && ends[lsent & LM] <= Rd) lsent++;
    },
    lineEnd(i) { return i < lw && i >= lw - LM ? ends[i & LM] : -1; },
    get produced() { return W; },
    get consumed() { return Rd; },
    get lines() { return lw; },
    get linesSent() { return lsent; },
    get z() { return z; },
  };
}

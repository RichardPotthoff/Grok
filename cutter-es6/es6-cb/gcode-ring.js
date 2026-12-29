/**
 * G-code producer for streaming with flow control (UART to a printer): the pull cursor over the arc rows
 * (esp32-stream/job-cursor.js, default next = cursorNext below) feeds the resumable sampler of gcode-bytes.js, which writes G1 lines straight into
 * a ring buffer (no strings, no allocation per line). The producer runs in slices and can stop between
 * any two lines: when the ring is full, or when its time budget for this event-loop turn is used up.
 * The consumer (uart-stream.js) takes bytes out of the ring and tells it how far it got.
 *
 *   const g = gcodeRing(printer, cursor, { ring: 2048 });
 *   g.produce(deadline)   -> PAUSED_FULL | PAUSED_TIME | DONE   (deadline: ms value of opts.now())
 *   g.ready()             bytes produced and not consumed; g.pos() ring index of the next one
 *   g.consume(k)          after k bytes were sent
 *   g.lineEnd(i)          byte offset just after line i (0-based; -1 if not produced yet)
 *
 * The bytes are the same as gcodeLines / gcodeBuf (same sampler, same number formatter, same header and
 * footer); bench-compare.js checks the whole file through the ring in slices of every size.
 *
 * Ring layout: buf has R + MAXLINE bytes; a line is always written contiguously at w, and the part that
 * ran past R is copied to the front (the "mirrored tail"), so the line writer never checks for wrap.
 * The consumer only reads [0, R). R is a multiple of CELL (32) so that the consumer can send aligned
 * 32-byte cells through views made once (esp32-stream: zero allocation while streaming).
 */
import { sampler, bufFixed3, bufInt, utf8, MAXLINE } from "./gcode-bytes.js";
import { startText, endText } from "./gcode-sink.js";
/** v107i: the generator cursor of esp32-stream/job-cursor.js ({it}); replaces cutter-cursor's cursorNext. */
export function cursorNext(c) {
  const r = c.it.next();
  return r.done ? null : r.value;
}

export const CELL = 32;
export const PAUSED_FULL = 1, PAUSED_TIME = 2, DONE = 3;
const HDR = 0, ROWS = 1, FTR = 2, END = 3;

function textBytes(s) { const a = []; utf8(s, (b) => a.push(b)); a.push(10); return Uint8Array.from(a); }

/**
 * @param {object} printer printerDefaults() overrides
 * @param {object} cursor a pull cursor, e.g. jobCursor(block).cursor
 * @param {{ring?: number, lines?: number, now?: () => number, next?: (cursor: object) => any[] | null}} [opts] ring bytes (multiple of 32, >= 512);
 *        lines: size of the line-end table (power of two, default 256); now: clock for produce(deadline);
 *        next: row source (default cursorNext; v92: a generator-backed cursor for any Block, see esp32-stream/job-cursor.js)
 */
export function gcodeRing(printer, cursor, opts) {
  const R = (opts && opts.ring) || 2048;
  if (R % CELL || R < 512) throw new RangeError("gcodeRing: ring must be a multiple of 32, >= 512");
  const LN = (opts && opts.lines) || 256, LM = LN - 1;
  if (LN & LM) throw new RangeError("gcodeRing: lines must be a power of two");
  const now = (opts && opts.now) || Date.now;
  const next = (opts && opts.next) || cursorNext;
  const buf = new Uint8Array(R + MAXLINE);
  const ends = new Float64Array(LN);           // ends[i & LM] = total bytes after line i
  let w = 0, W = 0, Rd = 0, lw = 0, lsent = 0; // write index, bytes produced / consumed, lines produced / fully consumed
  let phase = HDR, rowActive = false, tb = null, tp = 0, budget = 0, why = 0, deadline = 0;

  const room = () => R - (W - Rd) >= MAXLINE && lw - lsent < LM;
  // rowRun's room(): ring room, plus the time budget (clock read every 4 lines)
  const roomOrTime = () => {
    if (!room()) { why = PAUSED_FULL; return false; }
    if (--budget <= 0) { budget = 4; if (now() >= deadline) { why = PAUSED_TIME; return false; } }
    return true;
  };
  const line = (x, y, z, wantZ, e, wantE, f, wantF) => {
    let n = w;
    buf[n++] = 71; buf[n++] = 49; buf[n++] = 32; buf[n++] = 88;   // "G1 X"
    n = bufFixed3(buf, n, x);
    buf[n++] = 32; buf[n++] = 89;                                  // " Y"
    n = bufFixed3(buf, n, y);
    if (wantZ) { buf[n++] = 32; buf[n++] = 90; n = bufFixed3(buf, n, z); }
    if (wantE) { buf[n++] = 32; buf[n++] = 69; n = bufFixed3(buf, n, e); }
    if (wantF) { buf[n++] = 32; buf[n++] = 70; n = bufInt(buf, n, f); }
    buf[n++] = 10;
    W += n - w;
    if (n >= R) { for (let i = R; i < n; i++) buf[i - R] = buf[i]; n -= R; }   // mirrored tail
    w = n;
    ends[lw & LM] = W; lw++;
  };
  const S = sampler(printer, line);
  // v118f-c: ESP32 native helper (globalThis.gcodeNative, published by main.js). It samples each arc and
  // formats its G1 lines in C into nbuf; the bytes are copied into the ring exactly as line() does.
  // Absent on Node / host xst, where the JS sampler above runs unchanged.
  const nativeGcode = globalThis.gcodeNative;
  let ng = null, nbuf = null;
  if (nativeGcode !== undefined) {
    const q = S.p;
    ng = new nativeGcode();
    ng.begin(q.seg, q.tol, q.flow, q.filament, q.travel, q.speed, q.width, q.nozzle, q.layer, q.nominalSpeed, q.nominalWidth, q.maxSpeed);
    nbuf = new Uint8Array(MAXLINE);
  }
  const ncopy = (k) => {
    let n = w;
    for (let j = 0; j < k; j++) buf[n++] = nbuf[j];
    buf[n++] = 10;
    W += n - w;
    if (n >= R) { for (let i = R; i < n; i++) buf[i - R] = buf[i]; n -= R; }   // mirrored tail
    w = n;
    ends[lw & LM] = W; lw++;
  };
  const nativeStart = (s, da, extra) => {
    let flags = 0, width = 0, dw = 0, hl = 0, dhl = 0, dz = 0, zAbs = 0, fAbs = 0;
    if (extra) {
      if (extra.width != null) { flags |= 1; width = extra.width; }
      if (extra.dw != null) { flags |= 2; dw = extra.dw; }
      if (extra.hl != null) { flags |= 4; hl = extra.hl; }
      if (extra.dhl != null) { flags |= 8; dhl = extra.dhl; }
      if (extra.dz != null) { flags |= 16; dz = extra.dz; }
      if (extra.z != null) { flags |= 32; zAbs = extra.z; }
      if (extra.speed != null) { flags |= 64; fAbs = extra.speed; }
    }
    ng.arc(s, da, flags, width, dw, hl, dhl, dz, zAbs, fAbs);
  };
  // same contract as S.rowRun(room): false = paused before a line
  const nativeRun = () => {
    for (;;) {
      if (!roomOrTime()) return false;
      const k = ng.nextBytes(nbuf);
      if (k === 0) return true;
      ncopy(k);
    }
  };
  /** header / footer bytes, one at a time (rare); false = ring full */
  function text() {
    while (tp < tb.length) {
      if (R - (W - Rd) < 1 || lw - lsent >= LM) return false;
      const b = tb[tp++];
      buf[w] = b; w = w + 1 === R ? 0 : w + 1; W++;
      if (b === 10) { ends[lw & LM] = W; lw++; }
    }
    return true;
  }

  return {
    R, buf, S,
    /** run until the ring is full, the clock passes `dl`, or the file is complete */
    produce(dl) {
      deadline = dl; budget = 4;   // at least 3 lines per call: progress even with a deadline in the past
      for (;;) {
        if (phase === ROWS) {
          if (rowActive) {
            if (!(ng !== null ? nativeRun() : S.rowRun(roomOrTime))) return why;
            rowActive = false;
          }
          const r = next(cursor);
          if (r === null) { phase = FTR; tb = textBytes(endText(S.p)); tp = 0; continue; }
          if (ng !== null) nativeStart(r[0], r[1], r[2]); else S.rowStart(r[0], r[1], r[2]);
          rowActive = true;
        } else if (phase === HDR) {
          if (tb === null) { tb = textBytes(startText(S.p)); tp = 0; }
          if (!text()) return PAUSED_FULL;
          phase = ROWS; tb = null;
        } else if (phase === FTR) {
          if (!text()) return PAUSED_FULL;
          phase = END; tb = null;
        } else return DONE;
      }
    },
    get done() { return phase === END; },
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
    get z() { return ng !== null ? ng.z() : S.state.z; },
  };
}

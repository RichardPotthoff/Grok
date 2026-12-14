/**
 * v104: the app ends of a stream (esp32-stream POST /gcode/exchange). No dependencies, no allocation per byte.
 *
 *   sink "uart"  UART2 only (as before).
 *   sink "app"   loopback: uart-stream writes into a lineQueue instead of UART2 (io.write = q.write); the app's
 *                PrinterSim gets the lines from POST /gcode/exchange and sends its "ok" replies back in the next
 *                request (feedRx -> stream.readable), so paced mode's inflight backpressure works end to end.
 *   sink "both"  live mirror: UART2 keeps the ok flow control; every byte UART2 accepted is also copied into a
 *                lineQueue with drop = true (full: the oldest whole line goes, q.dropped counts them).
 *
 *   const q = lineQueue(2048);           bytes; whole lines only leave it
 *   q.write(pos, k, src)                 copy src[pos..pos+k) (the gcodeRing buffer); returns the bytes taken
 *                                        (0 = full, uart-stream retries on its 8 ms kick); drop: never refuses
 *   q.popLines(max)                      up to max complete lines (strings without "\n")
 *   feedRx(stream, rx, scratch)          rx: array of reply lines ("ok", "ok T:..."); each goes to stream.readable
 *   exchange({rx, maxLines}, ctx)        the POST /gcode/exchange reply object (see esp32-stream/README.md v104)
 */
export const SINKS = ["uart", "app", "both"];
export const sinkOf = (v) => (v === "app" || v === "both" ? v : "uart");

// v107d: the 160 B line scratch is made per queue at run time (inside lineQueue). A module-level typed array in a
// preloaded module is frozen into flash on the board, so writing it threw "not extensible or not writable".
/** the first k bytes of LINE as a string (one allocation; a plain loop if apply() cannot take a typed array) */
function piece(LINE, k) {
  const v = LINE.subarray(0, k);
  try { return String.fromCharCode.apply(null, v); }
  catch (e) { let t = ""; for (let i = 0; i < k; i++) t += String.fromCharCode(v[i]); return t; }
}

export function lineQueue(capacity, drop) {
  const cap = capacity | 0;
  const q = new Uint8Array(cap);
  const LINE = new Uint8Array(160);   // one line at a time (G-code lines are < 160 B; longer ones are joined from pieces)
  let rd = 0, n = 0, lines = 0, dropped = 0;
  function dropLine() {
    while (n > 0) {
      const b = q[rd];
      rd = rd + 1 === cap ? 0 : rd + 1;
      n--;
      if (b === 10) { lines--; break; }
    }
    dropped++;
  }
  return {
    write(pos, k, src) {
      if (drop) { while (n > 0 && cap - n < k) dropLine(); }
      let m = cap - n;
      if (m > k) m = k;
      let w = rd + n; if (w >= cap) w -= cap;
      for (let i = 0; i < m; i++) {
        const b = src[pos + i];
        q[w] = b;
        if (b === 10) lines++;
        w = w + 1 === cap ? 0 : w + 1;
      }
      n += m;
      return m;
    },
    popLines(max) {
      const out = [];
      while (lines > 0 && out.length < max) {
        // v107b: ONE string per line. v107 built it with s += String.fromCharCode(b): ~25 temporary strings (slot + chunk each)
        // per line, 750 per 30-line reply; on the board that filled the 45 KB chunk heap and made XS grow into the system heap
        let k = 0, s = "";
        for (;;) {
          const b = q[rd];
          rd = rd + 1 === cap ? 0 : rd + 1;
          n--;
          if (b === 10) break;
          if (b === 13) continue;
          if (k === LINE.length) { s += piece(LINE, k); k = 0; }
          LINE[k++] = b;
        }
        lines--;
        out.push(k ? (s ? s + piece(LINE, k) : piece(LINE, k)) : s);
      }
      return out;
    },
    clear() { rd = n = lines = 0; },
    get bytes() { return n; },
    get lines() { return lines; },
    get dropped() { return dropped; },
  };
}

/** each reply line (+ "\n") into stream.readable, through a small scratch buffer (ASCII; longer lines are cut) */
export function feedRx(stream, rx, scratch) {
  if (!stream || !rx || !rx.length) return 0;
  const buf = scratch || new Uint8Array(64);
  const L = buf.length - 1;
  let n = 0;
  for (let j = 0; j < rx.length; j++) {
    const t = String(rx[j]);
    const k = t.length < L ? t.length : L;
    for (let i = 0; i < k; i++) buf[i] = t.charCodeAt(i) & 255;
    buf[k] = 10;
    stream.readable(buf, k + 1);
    n++;
  }
  return n;
}

/**
 * ctx: {sink, stream, queue, scratch}. sink "app": rx goes to the stream first (acks free inflight slots, the
 * stream refills the queue at once), then up to maxLines lines are taken. "both": rx is ignored (UART2 acks).
 */
export function exchange(req, ctx) {
  const sink = ctx.sink || "uart";
  const stream = ctx.stream, q = ctx.queue;
  let max = req && req.maxLines > 0 ? req.maxLines | 0 : 32;
  if (max > 64) max = 64;
  if (sink === "app" && req && Array.isArray(req.rx)) feedRx(stream, req.rx, ctx.scratch);
  const lines = q ? q.popLines(max) : [];
  // v107b: stream.stats() builds a 26-field object + the fnv strings; at ~4 exchanges / s on the board that was garbage for nothing.
  // While the job runs the reply carries the counters only; the final reply (stream over) carries stats().fnv too.
  const state = stream ? stream.state : "idle";
  const running = state === "running";
  const fin = stream && !running ? stream.stats() : null;
  const nl = stream ? stream.linesSent : 0, na = stream ? stream.acks : 0;
  const out = { ok: true, sink, state, done: !running && (!q || q.lines === 0), lines,
    stats: { lines: nl, bytes: stream ? stream.bytes : 0, fnv: fin ? fin.fnv : undefined, inflight: nl - na } };
  if (q && q.dropped) out.dropped = q.dropped;
  return out;
}

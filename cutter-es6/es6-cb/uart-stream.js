/**
 * Stream the G-code of a gcodeRing (gcode-ring.js) to a serial port, event driven, with flow control.
 * Transport independent: the caller wires the ECMA-419 Serial callbacks to writable(count) / readable(bytes, n)
 * and supplies io.write(pos, k) (send k bytes of the ring starting at ring index pos; must not cross a
 * 32-byte cell boundary; false = refused, try again at the next writable()), io.defer(fn) (run fn in a later
 * event-loop turn, Timer.set(fn, 0)) and io.now() (ms).
 *
 * Modes
 *   free   max throughput: bytes go out as fast as the port accepts them (onWritable = backpressure, no
 *          data loss; the producer stops when the ring is full and resumes when it is half empty).
 *          Only whole aligned 32-byte cells are sent until the file is complete (zero-copy on ESP32).
 *   paced  Marlin-style handshake: at most `inflight` lines are sent and not yet answered by "ok";
 *          every received line that starts with "ok" releases one more line.
 *
 * Event loop: the producer runs in slices of at most sliceMs (default 5 ms) via io.defer, so serial
 * callbacks, timers and the HTTP server get turns in between; the ESP32 transmit FIFO holds 128 bytes,
 * i.e. 11 ms at 115200 baud, so a slice must be shorter than that to keep the line busy.
 *
 * Do not wait for onWritable to start or resume. The ESP32 Serial constructor enables the TX-empty
 * interrupt but xs_serial_write only re-enables it after a successful write, and the first onWritable
 * may never arrive (serial.c: txInterruptEnabled is never set in the constructor; the ISR posts
 * onWritable only if it actually fired). pump() therefore tries a write even when txFree is 0, and
 * io.later(fn, kickMs) (default 8 ms) retries while running with unsent data. onWritable remains the
 * fast path. io.write should return false or 0 on "output full", a positive byte count for a
 * (possibly partial) accept, or true for "all k bytes". It must not throw; pump still treats
 * "output full" / "would overflow" as a refusal and retries on the kick if a caller does throw.
 *
 * Ack watchdog (paced mode, needs io.later). A lost or stranded "ok" must not hang the stream forever:
 *   - all lines sent, no ack for ackTimeoutMs (default 5000): the stream ends with state "done" and
 *     stats().missingAcks = K, stats().warning = "missing acks: K ..." (the caller prints its rx check / dump);
 *   - lines still to send, no ack for ackTimeoutMs, 2x, 4x ...: io.warn(text) once per level (not an abort:
 *     a real printer may take long on one move); stats().ackWarnings counts them;
 *   - no ack for stuckMs (default 60000, 0 = never): the stream ends with state "stopped" and a warning.
 * io.diag() (optional) returns a small object (the FIFO cnt/rd/wr) that is kept as stats().fifoAtWarn
 * and passed to io.warn(text, diag). "No ack" time counts from the last ack or, if later, the last write.
 *
 * @param {ReturnType<import("./gcode-ring.js").gcodeRing>} ring
 * @param {{write: (pos: number, k: number) => boolean, defer: (fn: () => void) => void, later?: (fn: () => void, ms: number) => void, now: () => number, warn?: (text: string, diag?: object) => void, diag?: () => object}} io
 * @param {{mode?: "free" | "paced", inflight?: number, sliceMs?: number, hash?: boolean, ackTimeoutMs?: number, stuckMs?: number, onDone?: (s: object) => void}} [opts]
 */
import { CELL, PAUSED_TIME, PAUSED_FULL, DONE } from "./gcode-ring.js";

export const IDLE = "idle", RUNNING = "running", DONE_STATE = "done", STOPPED = "stopped";

export function uartStream(ring, io, opts) {
  const paced = !!(opts && opts.mode === "paced");
  const inflight = (opts && opts.inflight) || 4;
  const sliceMs = (opts && opts.sliceMs) || 5;
  const hash = !!(opts && opts.hash);
  const onDone = opts && opts.onDone;
  const R = ring.R, buf = ring.buf;
  let state = IDLE, scheduled = false, waitingRoom = false, txFree = 0, kickArmed = false;
  let acks = 0, rxAtStart = true, rxOk = 0;        // "ok" parser: 0 = nothing, 1 = 'o' seen, 2 = "ok", 3 = other
  let t0 = 0, tEnd = 0, lastWrite = -1, maxWriteGap = 0, maxSlice = 0, slices = 0, writes = 0, refused = 0;
  let onWritableCalls = 0, lastWritable = 0;
  const kickMs = (opts && opts.kickMs) || 8;
  const ackTimeoutMs = opts && opts.ackTimeoutMs != null ? opts.ackTimeoutMs : 5000;
  const stuckMs = opts && opts.stuckMs != null ? opts.stuckMs : 60000;
  let lastAckAt = 0, ackWarnings = 0, warnLevel = 0, watchArmed = false, missingAcks = 0, warning = "", fifoAtWarn = null;
  let h = 0x811c9dc5;

  function schedule() { if (!scheduled && state === RUNNING) { scheduled = true; io.defer(safe(slice)); } }
  function slice() {
    scheduled = false;
    if (state !== RUNNING) return;
    const a = io.now();
    const r = ring.produce(a + sliceMs);
    const dt = io.now() - a;
    if (dt > maxSlice) maxSlice = dt;
    slices++;
    if (r === PAUSED_TIME) schedule();
    else if (r === PAUSED_FULL) waitingRoom = true;
    pump();
  }
  function accepted(r, k) {
    if (r === true) return k;
    if (r === false || r == null) return 0;
    const n = r | 0;
    if (n <= 0) return 0;
    return n > k ? k : n;
  }
  function isOutputFull(e) {
    const s = e == null ? "" : (typeof e === "string" ? e : (e.message ? String(e.message) : String(e)));
    return s.indexOf("output full") >= 0 || s.indexOf("would overflow") >= 0;
  }
  function safe(fn) {
    return function () {
      try { return fn(); }
      catch (e) {
        if (isOutputFull(e)) { refused++; txFree = 0; scheduleKick(); return; }
        throw e;
      }
    };
  }
  function limit() {                 // bytes that may have been sent in total
    if (!paced) return ring.produced;
    const n = Math.min(acks + inflight, ring.lines);
    if (n <= 0) return 0;
    const e = ring.lineEnd(n - 1);
    return e < 0 ? ring.consumed : e;
  }
  function hasUnsent() { return state === RUNNING && limit() > ring.consumed; }
  function scheduleKick() {
    if (kickArmed || state !== RUNNING || !hasUnsent()) return;
    if (!io.later) return;
    kickArmed = true;
    io.later(safe(() => { kickArmed = false; if (state === RUNNING) pump(); }), kickMs);
  }
  function pump() {
    if (state !== RUNNING) return;
    const lim = limit();
    // When onWritable has not yet (or never) reported room, still try a write: the ESP32 FIFO
    // is 128 bytes and write() itself refuses if it is full. Keep going until a write is refused
    // or only a partial chunk is accepted (retry the remainder on the next pump / kick).
    const credit = txFree > 0;
    while (true) {
      const sent = ring.consumed;
      const avail = lim - sent;
      if (avail <= 0) break;
      const pos = sent % R;
      let k = CELL - (pos % CELL);
      if (k > avail) k = avail;
      if (credit && k > txFree) k = txFree;
      if (k <= 0) break;
      if (!paced && k < CELL && pos % CELL === 0 && !ring.done) break;   // wait for a whole cell
      const n = accepted(io.write(pos, k), k);
      if (!(n > 0)) { refused++; txFree = 0; break; }
      if (hash) for (let i = pos, e = pos + n; i < e; i++) h = Math.imul(h ^ buf[i], 0x01000193);
      const t = io.now();
      if (lastWrite >= 0 && t - lastWrite > maxWriteGap) maxWriteGap = t - lastWrite;
      lastWrite = t;
      writes++;
      if (credit) txFree -= n;
      ring.consume(n);
      if (n < k) { txFree = 0; break; }   // ring/FIFO had only n bytes of room
    }
    if (waitingRoom && ring.free() >= R >> 1) { waitingRoom = false; schedule(); }
    if (ring.done && ring.ready() === 0 && (!paced || acks >= ring.lines)) finish(DONE_STATE);
    else if (hasUnsent()) scheduleKick();
  }
  function diagNow() { try { return io.diag ? io.diag() : null; } catch (e) { return null; } }
  function outstanding() { return ring.linesSent - acks; }
  function armWatch() {
    if (watchArmed || state !== RUNNING || !paced || !io.later || !(ackTimeoutMs > 0)) return;
    watchArmed = true;
    io.later(safe(watch), Math.max(50, Math.min(500, ackTimeoutMs >> 2)));
  }
  function watch() {
    watchArmed = false;
    if (state !== RUNNING) return;
    const now = io.now();
    const idle = now - (lastWrite > lastAckAt ? lastWrite : lastAckAt);
    const out = outstanding();
    if (out > 0 && idle >= ackTimeoutMs) {
      const allSent = ring.done && ring.ready() === 0;
      const d = diagNow();
      const dtxt = d ? " fifo " + JSON.stringify(d) : "";
      if (allSent) {
        missingAcks = ring.lines - acks;
        fifoAtWarn = d;
        warning = "missing acks: " + missingAcks + " (all " + ring.lines + " lines sent, " + acks + " acked, no ack for " + idle + " ms)" + dtxt;
        if (io.warn) io.warn(warning, d);
        finish(DONE_STATE);
        return;
      }
      if (stuckMs > 0 && idle >= stuckMs) {
        fifoAtWarn = d;
        warning = "stuck: no ack for " + idle + " ms with " + out + " lines outstanding, " + ring.linesSent + "/" + ring.lines + " sent" + dtxt;
        if (io.warn) io.warn(warning, d);
        finish(STOPPED);
        return;
      }
      if (idle >= ackTimeoutMs * (1 << warnLevel)) {
        warnLevel++; ackWarnings++;
        fifoAtWarn = d;
        const text = "no ack for " + idle + " ms: " + out + " lines outstanding, " + acks + " acks, " + ring.linesSent + " lines sent" + dtxt;
        if (io.warn) io.warn(text, d);
      }
    }
    armWatch();
  }
  function finish(s) {
    if (state !== RUNNING) return;
    state = s; tEnd = io.now();
    if (onDone) onDone(stats());
  }
  function stats() {
    const el = (state === RUNNING ? io.now() : tEnd) - t0;
    return {
      state, mode: paced ? "paced" : "free", inflight: paced ? inflight : 0,
      lines: ring.linesSent, bytes: ring.consumed, produced: ring.produced, acks,
      elapsedMs: el, linesPerSec: el > 0 ? Math.round(ring.linesSent * 10000 / el) / 10 : 0,
      bytesPerSec: el > 0 ? Math.round(ring.consumed * 1000 / el) : 0,
      z: Math.round(ring.z * 1000) / 1000,
      maxSliceMs: maxSlice, maxWriteGapMs: maxWriteGap, slices, writes, refused,
      onWritable: onWritableCalls, lastWritable,
      missingAcks, ackWarnings, warning: warning || undefined, fifoAtWarn: fifoAtWarn || undefined,
      fnv: hash ? (h >>> 0).toString(16).padStart(8, "0") : undefined,
    };
  }
  return {
    start() { if (state !== IDLE) return; state = RUNNING; t0 = io.now(); lastAckAt = t0; schedule(); safe(pump)(); armWatch(); },
    stop() { finish(STOPPED); },
    /** Serial onWritable(count): count bytes can be written now */
    writable(count) { onWritableCalls++; lastWritable = count; txFree = count; safe(pump)(); },
    /** received bytes (bytes[0..n)): count lines starting with "ok" */
    readable(bytes, n) {
      for (let i = 0; i < n; i++) {
        const b = bytes[i];
        if (b === 10 || b === 13) { if (rxOk === 2) { acks++; lastAckAt = io.now(); warnLevel = 0; } rxOk = 0; rxAtStart = true; continue; }
        if (rxAtStart) { rxOk = b === 111 ? 1 : 3; rxAtStart = false; }   // 'o'
        else if (rxOk === 1) rxOk = b === 107 ? 2 : 3;                    // 'k'
      }
      safe(pump)();
    },
    stats,
    get state() { return state; },
    // v107b: cheap counters for POST /gcode/exchange (stats() builds a 26-field object and strings)
    get linesSent() { return ring.linesSent; },
    get bytes() { return ring.consumed; },
    get acks() { return acks; },
    get mode() { return paced ? "paced" : "free"; },   // v107f: for GET /progress
    get z() { return Math.round(ring.z * 1000) / 1000; },   // v107g: /progress, /sync
  };
}

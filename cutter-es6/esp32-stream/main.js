/*
 * esp32-stream: the duck cookie cutter's G-code streamed over UART2 to a printer (or printer_sim.py),
 * with Wi-Fi, a status web page and latency / GC measurements. ESP32 (`mcconfig -i -m -p esp32/nodemcu
 * ssid=... password=...`) and the Linux host build (host/run-host.sh: same manifest + preload, a pty
 * instead of UART2, the simulated Wi-Fi of the SDK).
 *
 * Boot sequence (all output via trace(), one line per event; see README.md):
 *   1. build the duck job and the callback state (as esp32-bench)
 *   2. latency, no Wi-Fi: forced GC x5 (Debug.gc(), Time.ticks), then the producer alone for 96 KB in
 *      5 ms slices (bytes thrown away): max slice, max event-loop gap (10 ms heartbeat timer), rate
 *   3. Wi-Fi station (ssid / password from the mcconfig command line, never in the repo). Retries with
 *      backoff if the first association fails (the ESP32 bind does not retry). After ~20 s without an
 *      IP, boot continues without Wi-Fi; retries keep going and the HTTP server starts when an IP arrives.
 *      On the first IP, step 2 runs again with Wi-Fi up. A later drop is retried the same way.
 *   4. HTTP server (config httpPort, default 80): GET /  (page), /status (JSON), /start?mode=paced|free
 *      &baud=115200&n=4, /stop — started once, as soon as there is an IP
 *      v91: /app/ (the Drawing app from flash). v92: POST /job (compile a script here, stream its block),
 *      GET /scripts, GET|PUT|DELETE /scripts/<name>.js (LittleFS), CORS for localhost (http-body.js)
 *      v94: GET /gcode, PUT|POST|DELETE /gcode/<name>.gcode (the app's G-code in flash, streamed by file-ring.js);
 *      a job that does not fit the heap is saved to flash and compiled after a restart (fresh heap)
 *   5. if config autostart=paced|free: start streaming at once (else wait for /start)
 * Streaming: es6-cb/cutter-cursor (pull rows) -> es6-cb/gcode-ring (resumable byte emitter, 2 KB ring)
 * -> es6-cb/uart-stream (free = backpressure only, paced = "ok" handshake, N lines in flight).
 * Everything allocates once per stream; nothing per line.
 */
import Timer from "timer";
import Time from "time";
import Debug from "debug";
import Instrumentation from "instrumentation";
import config from "mc/config";
import WiFi from "embedded:network/interface/wifi";
import HTTPServer from "embedded:network/http/server";
import Listener from "embedded:io/socket/listener";
import platformExit from "platform-exit";
import { buildDuck } from "es6-cb/bench-cases";
import { cutterCbState } from "es6-cb/cutter-cb";
import { cutterCursor, cursorReset, cursorNext } from "es6-cb/cutter-cursor";
import { gcodeRing, DONE } from "es6-cb/gcode-ring";
import { uartStream, RUNNING } from "es6-cb/uart-stream";
import { openSerial } from "serial-io";
import UartDiag from "uartdiag";
import { makeDiag } from "diag-tests";
import { startWiFi } from "wifi-session";
import WifiDiag from "wifidiag";
import { newGcState, accumulateGc } from "gc-delta";
import Resource from "Resource";
import { makeAppRoute } from "app-route";
import { DrawingRepl } from "es6/drawing-repl";
import { printerDefaults } from "es6/gcode";
import { makeJobRunner, compileNeed, memoryError } from "job-runner";
import { fileRing } from "file-ring";
import { jobCursor } from "job-cursor";
import { makeScriptStore } from "script-store";
import { fsFile } from "fs-file";
import MemDiag from "memdiag";
import { bodyRoute, jsonRoute, textRoute, cors, PREFLIGHT } from "http-body";
import wifiLocal from "wifi-local";

const log = (s) => trace(s + "\n");
const ms = () => Time.ticks;
const num = (v, d) => { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) ? n : d; };
/** An exception in a Timer or serial callback aborts XS and can reset the board (v78). */
function guard(fn) {
  return function () {
    try { return fn.apply(this, arguments); }
    catch (e) { try { log("timer error: " + (e && e.message ? e.message : e)); } catch (e2) {} }
  };
}

// ---- heap numbers (Instrumentation: -i and debug builds; -1 otherwise) ----
const I = {};
for (const k of ["System Free Memory", "XS Slot Heap Used", "XS Chunk Heap Used", "XS Garbage Collection Count"]) I[k] = Instrumentation.map(k);
const get = (k) => (I[k] === undefined ? -1 : Instrumentation.get(I[k]));
const heap = () => ({ chunk: get("XS Chunk Heap Used"), slot: get("XS Slot Heap Used"), free: get("System Free Memory"), gc: get("XS Garbage Collection Count") });
const peak = { chunk: 0, slot: 0, minFree: Infinity };
function sampleHeap() {
  const h = heap();
  if (h.chunk > peak.chunk) peak.chunk = h.chunk;
  if (h.slot > peak.slot) peak.slot = h.slot;
  if (h.free >= 0 && h.free < peak.minFree) peak.minFree = h.free;
  return h;
}

// ---- event-loop gap: a 10 ms heartbeat; the gap between two beats minus 10 is how long a turn blocked ----
const beat = { last: 0, maxGap: 0 };
const gcState = newGcState();
const sampleGc = () => accumulateGc(gcState, get("XS Garbage Collection Count"));
Timer.repeat(guard(() => {
  const t = ms();
  if (beat.last && t - beat.last > beat.maxGap) beat.maxGap = t - beat.last;
  beat.last = t;
  sampleGc();
}), 10);
const resetGap = () => { beat.maxGap = 0; beat.last = 0; };

// ---- configuration ----
const cfg = {
  baud: num(config.baud, 115200), mode: config.autostart || "", inflight: num(config.inflight, 4),
  sliceMs: num(config.sliceMs, 5), ring: num(config.ring, 2048), hash: config.hash !== "0",
  httpPort: num(config.httpPort, 80), device: config.serialDevice || "",
  tx: num(config.txPin, 17), rx: num(config.rxPin, 16),
  uartPort: num(config.uartPort, 2), uartDriver: config.uartDriver || "idf", uartRoute: config.uartRoute || "iomux",
  uartClk: num(config.uartClk, 0), uartTxOe: config.uartTxOe === "0" ? 0 : 1, uartRxFix: config.uartRxFix === "0" ? 0 : 1,
  wifiPreDisconnect: config.wifiPreDisconnect === "1" ? 1 : 0, wifiLog: config.wifiLog === "1" ? 1 : 0, wifiAttemptMs: num(config.wifiAttemptMs, 0), wifiRetryMs: num(config.wifiRetryMs, 0),
  ackTimeoutMs: num(config.ackTimeoutMs, 5000), stuckMs: num(config.stuckMs, 60000),
  scriptRoot: config.scriptRoot || "/", corsOrigins: config.corsOrigins || "", maxJob: num(config.maxJob, 24576), jobMinFree: num(config.jobMinFree, 32768),
  // v94: the boot latency tests build the built-in duck (~48 KB of XS slots on the ESP32). The XS heaps never give
  // memory back to the system heap, which is where the job compiler works, so they are off unless bootTests=1.
  bootTests: config.bootTests === "1",
  // v94: compile pre-check margin, "compile with a fresh heap" (restart; jobFresh=0: never), G-code upload limit
  jobMargin: num(config.jobMargin, 8192), jobFresh: config.jobFresh !== "0", maxGcode: num(config.maxGcode, 1572864),
};
// Changes on every boot. Diagnostic URLs must carry &boot=<this id> (the page reads it from /status): a browser
// that retries a GET after the board crashed and rebooted sends the old id and is refused instead of crashing it again.
const bootId = Math.floor(Math.random() * 0xffffff).toString(16) + (Time.ticks & 0xfff).toString(16);

// ---- 1. job ----
// The built-in duck (es6-cb/bench-cases) is the job at boot (latency tests, /start). v92: POST /job replaces it with
// a script compiled on the device; the duck is then released and rebuilt only when it is needed again.
let job, printer, st, cursor;
let t = ms();
function buildBuiltin() {
  let t0 = ms();
  ({ block: job, printer } = buildDuck());
  const tBuild = ms() - t0; t0 = ms();
  st = cutterCbState(job);
  cursor = cutterCursor(st);
  return { tBuild, tState: ms() - t0 };
}
function releaseBuiltin() { job = printer = st = cursor = null; }
const builtinCursor = () => ({ kind: "cutter-cb", cursor, next: cursorNext, reset() { cursorReset(cursor); } });
if (cfg.bootTests) {
  const b = buildBuiltin();
  log(`esp32-stream: build ${b.tBuild} ms, cutterCbState ${b.tState} ms, heap ${JSON.stringify(sampleHeap())}`);
}
else log(`esp32-stream: built-in duck not built at boot (bootTests=1 to run the boot tests), heap ${JSON.stringify(sampleHeap())}`);
/** what /start streams: {name, block, printer, jc: jobCursor(...)}; null = the built-in duck (rebuilt on demand) */
let loaded = null;
let compiling = null;          // name of the job being compiled
let lastJob = null;            // the last POST /job result as reported in /status (no block / log)
let jobSeq = 0;
function ensureLoaded() {
  if (loaded) return loaded;
  if (!job) buildBuiltin();
  return { name: "builtin duck", source: "builtin", printer, jc: builtinCursor() };
}

// ---- 2. latency tests ----
function gcTest(label) {
  const T = [];
  for (let i = 0; i < 5; i++) { const a = ms(); Debug.gc(); T.push(ms() - a); }
  const r = { label, gcMs: T, maxMs: Math.max(...T), heap: sampleHeap() };
  log(`gc ${label}: ${T.join(" ")} ms (forced, x5)  heap ${JSON.stringify(r.heap)}`);
  return r;
}
/** the producer alone for `bytes` (thrown away) in sliceMs slices, as when streaming; then done() */
// The stop test (`g.produced >= bytes`) runs after each time-sliced produce() step; a step ends when the ring is full or
// the 5 ms slice is used up, and where a slice ends depends on timing (Wi-Fi, GC). So bytes / lines of two runs over the
// same generator differ by up to one step (v86: 98378 B / 3492 lines vs 98348 B / 3491 lines, one 30-byte line); the
// G-code itself is identical. `overshoot` is how far past the target the last step went.
function genTest(label, bytes, done) {
  if (!job) buildBuiltin();
  cursorReset(cursor);
  const g = gcodeRing(printer, cursor, { ring: cfg.ring, now: ms });
  sampleGc();
  const gc0 = gcState.total;
  let maxSlice = 0, slices = 0;
  resetGap();
  const t0 = ms();
  const step = () => {
    const a = ms();
    const r = g.produce(a + cfg.sliceMs);
    const d = ms() - a; if (d > maxSlice) maxSlice = d; slices++;
    g.consume(g.ready());
    sampleGc();
    if (r !== DONE && g.produced < bytes) { Timer.set(guard(step), 0); return; }
    const el = ms() - t0, h1 = sampleHeap();
    sampleGc();
    const res = { label, bytes: g.produced, overshoot: g.produced - bytes, lines: g.lines, ms: el, bytesPerSec: Math.round(g.produced * 1000 / el), slices, maxSliceMs: maxSlice, maxLoopGapMs: beat.maxGap, gc: gcState.total - gc0 };
    log(`gen ${label}: ${JSON.stringify(res)}`);
    results[label] = res;
    done();
  };
  Timer.set(guard(step), 0);
}
const results = {};

// ---- streaming ----
let port = null, stream = null, ring = null, last = null, lastLog = 0, startHeap = null, streamEnd = null, streamJob = null, lastStats = null;
let portKey = "";
/** o: {baud, port, transmit, receive, driver, route, callbacks?, rxPollMs?}; reopened when anything changes */
function openPortFor(o) {
  const key = JSON.stringify(o);
  if (port && portKey !== key) closePort();
  if (!port) { port = openSerial(cfg.device ? { device: cfg.device, baud: o.baud } : o); portKey = key; }
  return port;
}
/** v87: close and reopen the port n times (same options) and log the receive FIFO right after each open */
function reopenPort(baud, n, q) {
  if (stream && stream.state === RUNNING) return { error: "stream running; /stop first" };
  stopUartTest();
  diag.stop();
  const states = [];
  for (let i = 0; i < n; i++) {
    closePort();
    openPortFor(uartOpts(baud, q));
    const f = port.rxState();
    states.push(f);
    log(`reopen #${i + 1}: rx fifo at open ${f ? `cnt ${f.cnt} rd ${f.rd} wr ${f.wr} avail ${f.avail} offset ${f.offset}` : "n/a"} conf ${JSON.stringify(port.rxConf())}`);
  }
  return { reopened: n, states };
}
function closePort() {
  stopUartTest();
  if (port) { try { port.close(); } catch (e) { log("port close: " + e); } port = null; portKey = ""; }
}
/** v85/v86: receive capture plus the consistency check (rxCallback + rxPolled must equal rx.total) and onWritable causes */
function dumpRx(why) {
  try {
    if (!port || port.rxDumped) return;
    const s = port.rxSummary(48), d = port.diag, sum = (d.rxCallback || 0) + (d.rxPolled || 0), total = s.total || 0;
    if (!(total > 0 || sum > 0 || d.rxNested || d.onWritable)) return;
    port.rxDumped = true;
    const match = sum === total ? "MATCH" : "MISMATCH";
    log(`rx check (${why}): rxCallback=${d.rxCallback} + rxPolled=${d.rxPolled} = ${sum}, rx.total=${total} ${match}` +
      (sum === total ? "" : " delta=" + (sum - total)) + ` nested=${d.rxNested || 0}`);
    if (port.wrLine) log(port.wrLine());
    if (port.mismatchLine) log(port.mismatchLine());
    const f = port.rxState ? port.rxState() : null, fl = port.rxFlush;
    log(`rx fifo now: ${f ? `cnt ${f.cnt} rd ${f.rd} wr ${f.wr} avail ${f.avail} offset ${f.offset}` : "n/a"}; start flush: ${fl ? `discarded ${fl.discarded} B in ${fl.reads} reads` : "n/a"}; conf ${JSON.stringify(port.rxConf ? port.rxConf() : null)}`);
    if (total > 0) {
      log(`rx dump (${why}):`);
      for (const l of port.rxLines()) log(l);
    }
  } catch (e) { log("rx dump: " + e); }
}
/** the UART the stream / uart test use: config defaults, overridden by ?port=&driver=&route= */
function uartOpts(baud, q) {
  q = q || {};
  const p = num(q.port, cfg.uartPort);
  return { baud, port: p, transmit: num(q.tx, cfg.tx), receive: num(q.rx, cfg.rx), driver: q.driver || cfg.uartDriver, route: q.route || cfg.uartRoute,
    uartclk: num(q.uartclk, cfg.uartClk), txoe: q.txoe !== undefined ? num(q.txoe, 1) : cfg.uartTxOe,
    rxfix: q.rxfix !== undefined ? num(q.rxfix, 1) : cfg.uartRxFix };
}
function startStream(mode, baud, inflight, q) {
  if (stream && stream.state === RUNNING) return { error: "running" };
  diag.stop();
  openPortFor(uartOpts(baud, q));
  const L = ensureLoaded();
  L.jc.reset();
  ring = L.makeRing ? L.makeRing() : gcodeRing(L.printer, L.jc.cursor, { ring: cfg.ring, now: ms, next: L.jc.next });
  streamJob = { name: L.name, source: L.source || "job", cursor: L.jc.kind };
  startHeap = heap();
  sampleGc();
  const gcStream0 = gcState.total;
  startHeap = { ...startHeap, gcAcc: gcStream0 };
  resetGap();
  streamEnd = null;
  stopUartTest();
  stream = uartStream(ring, { write: port.write, defer: (fn) => Timer.set(guard(fn), 0), later: (fn, ms) => Timer.set(guard(fn), ms), now: ms,
      warn: (text) => log("WARN " + text), diag: () => port.rxState() },
    { mode, inflight, sliceMs: cfg.sliceMs, hash: cfg.hash, ackTimeoutMs: num(q && q.ackTimeout, cfg.ackTimeoutMs), stuckMs: num(q && q.stuck, cfg.stuckMs),
      onDone: guard((s) => {
      // freeze the loop-gap and GC figures of the stream itself; what happens afterwards (HTTP, /status, GC) is counted separately
      sampleGc();
      streamEnd = { maxLoopGapMs: beat.maxGap, gcDuringStream: gcState.total - gcStream0, endGc: gcState.total };
      resetGap();
      last = status();
      log(`stream ${s.state}: ${JSON.stringify(last)}`);
      dumpRx(s.state);
      if (cfg.device && config.exitWhenDone === "1") Timer.set(guard(() => platformExit(0)), 2000);   // let the pty drain
    }) });
  port.attach(ring, stream);     // also throws away what the previous run left in the receive FIFO (pointer based)
  const fl = port.rxFlush, f0 = port.rxState(), cf = port.rxConf();
  log(`rx flush at start: ${fl ? `discarded ${fl.discarded} B in ${fl.reads} reads staleCnt ${fl.staleCnt} residual ${fl.residual}` : "n/a"}; fifo ${f0 ? `cnt ${f0.cnt} rd ${f0.rd} wr ${f0.wr}` : "n/a"}; conf ${JSON.stringify(cf)}; gate=${port.driver === "idf" ? "idf" : port.diag.rxFix ? "pointers" : "count (rxfix=0 diagnostic)"}`);
  stream.start();
  log(`stream start: mode=${mode} baud=${baud}${mode === "paced" ? " inflight=" + inflight : ""} ring=${cfg.ring} slice=${cfg.sliceMs} ms uart${port.portNo} tx=GPIO${port.tx} rx=GPIO${port.rx} driver=${port.driver} route=${port.route} txoe=${port.diag.txoe}`);
  return { ok: true };
}
function status() {
  const s = stream ? stream.stats() : lastStats || { state: "idle" };
  const d = port ? port.diag : {};
  const h = sampleHeap();
  const ended = !!streamEnd && stream && stream.state !== RUNNING;     // v87: frozen when the stream ends
  return { bootId, ...s, job: jobStatus(), memdiag: { ...MemDiag.info(), xs: MemDiag.xs(), stackFree: MemDiag.stack() }, baud: port ? port.baud : cfg.baud, maxLoopGapMs: ended ? streamEnd.maxLoopGapMs : beat.maxGap,
    gcDuringStream: ended ? streamEnd.gcDuringStream : (startHeap ? gcState.total - startHeap.gcAcc : undefined),
    maxLoopGapSinceStreamEndMs: ended ? beat.maxGap : undefined, gcSinceStreamEnd: ended ? gcState.total - streamEnd.endGc : undefined,
    onWritable: s.onWritable, lastWritable: s.lastWritable,
    writes: s.writes, refused: s.refused, acks: s.acks,
    writeErrors: d.writeErrors || 0, lastWriteError: d.lastError || "",
    uart: { ...d, txFifo: port ? port.txCount() : -1, rxFifo: port ? port.rxCount() : -1 },
    rx: port ? port.rxSummary(48) : null,
    uartCfg: { port: cfg.uartPort, tx: cfg.tx, rx: cfg.rx, driver: cfg.uartDriver, route: cfg.uartRoute, uartClk: cfg.uartClk, uartTxOe: cfg.uartTxOe, uartRxFix: cfg.uartRxFix, native: !!UartDiag.native },
    uartTest: uartTestInfo(), diag: diag.status(),
    heap: h, peak: { chunk: peak.chunk, slot: peak.slot, minFree: peak.minFree === Infinity ? -1 : peak.minFree },
    wifi: wifiInfo, tests: results };
}
Timer.repeat(guard(() => {   // progress on the console every 10 s while streaming
  if (!stream || stream.state !== RUNNING) return;
  const s = stream.stats(), h = sampleHeap();
  const d = port ? port.diag : {};
  log(`progress: lines=${s.lines} bytes=${s.bytes} ${s.linesPerSec} lines/s ${s.bytesPerSec} B/s z=${s.z} maxSlice=${s.maxSliceMs} maxWriteGap=${s.maxWriteGapMs} maxLoopGap=${beat.maxGap} ms onWritable=${s.onWritable} last=${s.lastWritable} writes=${s.writes} refused=${s.refused} writeErrors=${d.writeErrors || 0} acks=${s.acks} heap ${JSON.stringify(h)}`);
}), 10000);


// ---- UART2 self-test (GET /uarttest, autostart=uarttest): one "uart2 test N\n" per second ----
let uartTest = null;
function uartTestInfo() {
  return uartTest ? { running: true, n: uartTest.n, baud: uartTest.baud } : { running: false };
}
function rxText(bytes, n) {
  let s = "";
  for (let i = 0; i < n; i++) {
    const c = bytes[i];
    s += (c >= 32 && c < 127) ? String.fromCharCode(c) : (c === 10 ? "\\n" : c === 13 ? "\\r" : "\\x" + (c + 256).toString(16).slice(1));
  }
  return s;
}
function stopUartTest() {
  if (!uartTest) return;
  if (uartTest.timer) Timer.clear(uartTest.timer);
  if (port) port.onRaw = null;
  if (uartTest.flushRx) try { uartTest.flushRx(true); } catch (e) {}
  log("uart test stop after " + uartTest.n + " lines");
  dumpRx("uart test stop");
  uartTest = null;
}
function startUartTest(baud, q) {
  if (stream && stream.state === RUNNING) return { error: "stream running; /stop first" };
  stopUartTest();
  diag.stop();
  openPortFor(uartOpts(baud, q));
  port.rxReset();
  let rxWin = { t: ms(), n: 0, chunks: 0, sample: "" };
  const flushRx = (force) => {
    if (!rxWin.n) return;
    const el = ms() - rxWin.t;
    log(`uart rx: ${rxWin.n} B in ${rxWin.chunks} chunks over ${el} ms, sample ${rxWin.sample || "-"}${rxWin.n > 16 ? "..." : ""}`);
    rxWin = { t: ms(), n: 0, chunks: 0, sample: "" };
  };
  port.onRaw = (bytes, n) => {
    if (!(n > 0)) return;
    if (!rxWin.sample) {
      let h = "";
      for (let i = 0; i < n && i < 16; i++) h += (bytes[i] + 256).toString(16).slice(1);
      rxWin.sample = h;
    }
    rxWin.n += n; rxWin.chunks++;
    if (ms() - rxWin.t >= 1000) flushRx();
  };
  const tick = () => {
    if (!uartTest) return;
    uartTest.n++;
    const line = "uart2 test " + uartTest.n + "\n";
    const before = port.txCount();
    const allBefore = (port.driver === "moddable" && UartDiag.native) ? [UartDiag.txCount(0), UartDiag.txCount(1), UartDiag.txCount(2)] : null;
    const ok = port.writeRaw(line);
    const after = port.txCount();
    const allAfter = allBefore ? [UartDiag.txCount(0), UartDiag.txCount(1), UartDiag.txCount(2)] : null;
    const d = port.diag;
    log("uart test " + uartTest.n + (ok ? " written" : " write refused") +
      (d.writeErrors ? " writeErrors=" + d.writeErrors + " " + d.lastError : "") +
      " onWritable=" + d.onWritable + " last=" + d.lastWritable + " rxCallback=" + d.rxCallback + " rxPolled=" + d.rxPolled +
      (before >= 0 ? " txFifo " + before + "->" + after : "") +
      (allAfter ? " txFifoAll " + allBefore.join(",") + "->" + allAfter.join(",") : ""));
    if (uartTest.n % 5 === 1) { const l = diag.snapshotLine(port); if (l) log("uart test " + l); }
  };
  uartTest = { n: 0, baud, timer: null, flushRx };
  const tickG = guard(tick);
  tickG();
  uartTest.timer = Timer.repeat(tickG, 1000);
  log(`uart test start: baud=${baud} uart${port.portNo} tx=GPIO${port.tx} rx=GPIO${port.rx} driver=${port.driver} route=${port.route} txoe=${port.diag.txoe} (watch the FTDI in tio on the UART adapter, not the console)`);
  return { ok: true, baud, port: port.portNo, driver: port.driver, route: port.route };
}

// ---- hardware diagnostics (diag-tests.js): /square /pinread /loopback /fifoprobe /regs /uartclk /uartregs /rxtest ----
const Digital = (typeof device !== "undefined" && device.io && device.io.Digital) || null;
const diag = makeDiag({
  Timer, now: ms, log, Digital, UartDiag,
  defaults: { baud: cfg.baud, port: cfg.uartPort, tx: cfg.tx, rx: cfg.rx, driver: cfg.uartDriver, route: cfg.uartRoute, uartclk: cfg.uartClk, txoe: cfg.uartTxOe, rxfix: cfg.uartRxFix },
  busy: () => (stream && stream.state === RUNNING ? "stream running; /stop first" : null),
  openPort: (o) => { stopUartTest(); return openPortFor(o); },
  closePort,
});

// ---- HTTP ----
const PAGE = `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>esp32-stream</title>
<style>body{font:15px -apple-system,sans-serif;margin:1em}pre{background:#eee;padding:.6em;white-space:pre-wrap}button{font-size:1em;margin:.2em}fieldset{margin:.4em 0;padding:.2em .5em}</style>
<h3>esp32-stream</h3><p><a href="/app/">Drawing app</a> (refused while a stream runs)</p><div><button onclick="go('/start?mode=paced')">start paced</button><button onclick="go('/start?mode=free')">start free</button><button onclick="go('/uarttest')">uart test</button><button onclick="go('/stop')">stop</button>
<select id=b><option>115200<option>230400<option>460800<option>921600<option>9600</select>
uart<select id=p><option>2<option>1</select><select id=d><option>idf<option>moddablefix<option>moddable</select><select id=r><option>iomux<option>matrix</select>
<label><input type=checkbox id=c>uartclk</label> <label><input type=checkbox id=t>txoe=0 (skip pad enable)</label></div>
<fieldset><legend>pin / UART diagnostics (stop the stream first)</legend>
<button onclick="go('/square?pin=17&hz=2')">square 17 @2Hz</button><button onclick="go('/square?pin=17&burst=1')">square 17 burst</button><button onclick="go('/square?pin=16&hz=2')">square 16 @2Hz</button><button onclick="go('/pinread?pin=16')">read pin 16</button><button onclick="go('/pinread?pin=17')">read pin 17</button><br>
<button onclick="go('/loopback?internal=1')">loopback internal</button><button onclick="go('/loopback')">loopback 16-17 jumper</button><button onclick="go('/fifoprobe?baud=9600')">fifo probe 9600</button><button onclick="go('/regs')">registers</button><button onclick="go('/uartclk')">uartclk (clock on, reset off)</button><button onclick="go('/uartregs')">uart regs (moddable, moddablefix, idf)</button><button onclick="go('/rxtest')">rx test (Pi sends 200 lines)</button><label><input type=checkbox id=x>rxfix=0</label>
<button onclick="go('/wificycle?preDisconnect=1')">wifi cycle (pre-disconnect)</button></fieldset>
<pre id=s>…</pre>
<script>let bid='';function go(u){const o=u.split('?')[0],sep=()=>u.indexOf('?')>=0?'&':'?';
if(['/start','/uarttest','/loopback'].indexOf(o)>=0)u+=sep()+'baud='+b.value;
if(['/start','/uarttest','/loopback','/fifoprobe','/regs','/uartclk','/uartregs','/rxtest'].indexOf(o)>=0)u+=sep()+'port='+p.value+'&driver='+d.value+'&route='+r.value;
if(['/start','/uarttest','/loopback','/fifoprobe'].indexOf(o)>=0&&c.checked)u+=sep()+'uartclk=1';
if(['/start','/uarttest','/loopback','/fifoprobe'].indexOf(o)>=0&&t.checked)u+=sep()+'txoe=0';
if(['/start','/uarttest','/rxtest'].indexOf(o)>=0&&x.checked)u+=sep()+'rxfix=0';
if(['/square','/pinread','/loopback','/fifoprobe','/uartclk','/uartregs','/rxtest','/wificycle'].indexOf(o)>=0){if(!bid){s.textContent='waiting for /status (boot id)';return}u+=sep()+'boot='+bid}
fetch(u).then(r=>r.json()).then(show).catch(e=>{s.textContent='request failed: '+e})}
function show(j){const t=j&&(j.bootId||(j.status&&j.status.bootId));if(t)bid=t;s.textContent=JSON.stringify(j,null,1)}setInterval(()=>fetch('/status').then(r=>r.json()).then(show).catch(()=>{}),1000)</script>`;
function route(contentType, text) {
  const data = ArrayBuffer.fromString(text);
  return {
    pos: 0,
    onResponse(response) {
      response.headers.set("content-type", contentType);
      response.headers.set("content-length", data.byteLength);
      response.headers.set("cache-control", "no-store");
      this.respond(response);
    },
    onWritable(count) {
      const r = this.route, n = Math.min(count, data.byteLength - r.pos);
      if (n > 0) { this.write(new Uint8Array(data, r.pos, n)); r.pos += n; }
    },
  };
}
const json = (o) => route("application/json", JSON.stringify(o));
function query(q) { const o = {}; for (const kv of (q || "").split("&")) { const i = kv.indexOf("="); if (i > 0) o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } return o; }
// v91: the Drawing app from flash (tools/build-app.py -> appdata/ -> manifest "data"); refused while a stream runs
const appRoute = makeAppRoute({
  Resource, now: ms, log,
  isBusy: () => (stream && stream.state === RUNNING ? "stream running; /stop first" : null),
});
// ---- v92: jobs (POST /job) and the flash script store (/scripts) ----
let store = null;
try {
  store = makeScriptStore(fsFile(cfg.scriptRoot), { maxScript: 32768 });
  const i = store.info();
  log(`scripts: ${i.scripts} in ${cfg.scriptRoot} (${i.bytes} B; flash ${i.used} of ${i.total} B used)`);
} catch (e) { store = null; log(`scripts: store unavailable: ${e}`); }
// v94: the app's G-code (PUT /gcode/<name>.gcode), one file at a time, streamed from flash by file-ring.js
let gstore = null;
const GMETA = "gcode-meta.json";      // {name: {lines, size}} of the stored G-code (counted while it arrived)
let gmeta = {};
try {
  gstore = makeScriptStore(fsFile(cfg.scriptRoot), { ext: ".gcode", maxScript: cfg.maxGcode, single: true });
  try { gmeta = JSON.parse(fsFile(cfg.scriptRoot).read(GMETA)) || {}; } catch (e) { gmeta = {}; }
  const l = gstore.list();
  if (l.length) log(`gcode: ${l.map((e) => e.name + ".gcode " + e.size + " B").join(", ")}`);
} catch (e) { gstore = null; log(`gcode: store unavailable: ${e}`); }
function saveGmeta() {
  const fs = fsFile(cfg.scriptRoot);
  const keep = {};
  for (const e of gstore.list()) if (gmeta[e.name]) keep[e.name] = gmeta[e.name];
  gmeta = keep;
  fs.remove(GMETA);
  const w = fs.open(GMETA);
  w.write(new Uint8Array(ArrayBuffer.fromString(JSON.stringify(gmeta))));
  w.close();
}
function dropGcode() {
  if (!loaded || loaded.source !== "gcode") return;
  if (loaded.reader) { try { loaded.reader.close(); } catch (e) {} }
  loaded = null;
}
/** load a stored G-code file as what /start streams (no compile: file-ring.js reads it in 1 KB pieces) */
function loadGcode(name) {
  const n = gstore.name(name);
  let size = -1;
  for (const e of gstore.list()) if (e.name === n) size = e.size;
  if (size < 0) throw httpError(404, "no G-code " + JSON.stringify(n + ".gcode"));
  releaseBuiltin();
  dropGcode();
  const meta = gmeta[n] || {};
  const file = gstore.file(n), fs = fsFile(cfg.scriptRoot);
  const jc = { kind: "gcode-file", reset() {} };
  loaded = {
    id: ++jobSeq, name: n + ".gcode", source: "gcode", via: "uploaded G-code", printer: null, jc,
    expect: meta.lines > 0 ? { lines: meta.lines } : undefined, size,
    reader: null,
    makeRing() {
      if (this.reader) { try { this.reader.close(); } catch (e) {} }
      this.reader = fs.reader(file);
      return fileRing(this.reader, { ring: cfg.ring, now: ms });
    },
  };
  return loaded;
}
// v94: compile memory. XS compiles in the system heap (an arena of 4 KB chunks, ~12 KB + 19 B per character on
// the ESP32, job-runner.js compileNeed), and the XS heaps never give back what they grew to, so the heap a compile
// can use is what a fresh boot has, minus what jobs before it left the XS heaps holding.
const kb1 = (n) => (n / 1024).toFixed(1) + " KB";
const xsHeld = (x) => x.slotHeld + x.chunkHeld;
let readyXs = null;            // MemDiag.xs() when boot was done (after()): the "fresh heap" baseline
function memCheck(chars, what) {
  const i = MemDiag.info();
  if (!(i.free >= 0)) return null;                         // no system heap numbers (host without simFree)
  const need = compileNeed(chars);
  if (i.free >= need + cfg.jobMargin && i.largest >= 4200) return null;   // the arena takes 4 KB blocks
  return { message: `not enough memory to compile the ${what} (${chars} characters): needs ~${kb1(need)} + ${kb1(cfg.jobMargin)} margin, system heap has ${kb1(i.free)} free (largest block ${kb1(i.largest)})`,
    need, margin: cfg.jobMargin, free: i.free, largest: i.largest, chars };
}
/** the system heap free after a restart (what the XS heaps grew since boot comes back), or -1 if unknown */
function freshFree() {
  const i = MemDiag.info();
  if (!(i.free >= 0) || !readyXs) return -1;
  return i.free + Math.max(0, xsHeld(MemDiag.xs()) - xsHeld(readyXs));
}
const PENDING = "pending-job.json";
const runner = makeJobRunner({ DrawingRepl, printerDefaults, store, log, now: ms, maxScript: cfg.maxJob, memCheck });
const streamBusy = () => (stream && stream.state === RUNNING ? "a stream is running; GET /stop first" : null);
function jobStatus() {
  return {
    loaded: loaded ? { name: loaded.name, id: loaded.id, via: loaded.via, cursor: loaded.jc.kind, expect: loaded.expect } : { name: "builtin duck", cursor: "cutter-cb", expect: { lines: 35089 } },
    compiling, last: lastJob, streaming: streamJob,
  };
}
const httpError = (status, message) => { const e = new Error(message); e.status = status; return e; };
function utf8Collector(limit) {
  const parts = [];
  let n = 0;
  return {
    chunk(view) { if ((n += view.byteLength) > limit) throw httpError(413, "body too large"); parts.push(view.slice()); },
    text() {
      const all = new Uint8Array(n);
      let o = 0;
      for (const v of parts) { all.set(v, o); o += v.byteLength; }
      parts.length = 0;
      return String.fromArrayBuffer(all.buffer);
    },
  };
}
/** POST /job: {name?, script, printer?, start?: true, mode?: "paced"|"free", baud?, inflight?} */
async function postJob(body) {
  if (streamBusy()) throw httpError(409, streamBusy());
  if (compiling) throw httpError(409, "already compiling job " + JSON.stringify(compiling));
  let req;
  try { req = JSON.parse(body); } catch (e) { throw httpError(400, "body is not JSON: " + (e && e.message)); }
  if (!req || typeof req !== "object") throw httpError(400, "body must be a JSON object");
  const id = ++jobSeq;
  const name = typeof req.name === "string" && req.name ? req.name.slice(0, 64) : "job " + id;
  compiling = name;
  dropGcode();
  loaded = null;
  releaseBuiltin();                    // the duck's cutter-cb state is ~30 KB; rebuilt on demand
  // v93: the finished stream still holds the previous job (ring -> cursor -> state) and the port holds the stream:
  // keep its numbers for /status, close the port (frees the UART driver buffers too; /start reopens it)
  if (stream) lastStats = stream.stats();
  closePort();
  stream = ring = null;
  Debug.gc();
  const before = { ...MemDiag.info(), xs: MemDiag.xs() };
  // v94: refuse (or restart for a fresh heap) before the parser runs out: XS aborts (reboots) if a parser chunk
  // malloc fails, and a failed code malloc is the "invalid script" of v93
  let pre = null;
  if (before.free >= 0 && before.free < cfg.jobMinFree)
    pre = memoryError(`system heap ${kb1(before.free)} free < jobMinFree ${kb1(cfg.jobMinFree)}`, { free: before.free });
  else if (typeof req.script === "string") {
    const m = memCheck(req.script.length, "job");
    if (m) pre = memoryError(m.message, m);
  }
  if (pre) {
    compiling = null;
    return memoryReply(req, id, name, pre, { before });
  }
  MemDiag.parserPeak();
  MemDiag.windowStart();
  let r;
  try { r = await runner.run(req); }
  finally { compiling = null; }
  let jc = null;
  if (r.ok) {
    try { jc = jobCursor(r.block, { cutterCbState, cutterCursor, cursorReset, cursorNext }); }
    catch (e) { r = { ok: false, error: { phase: "result", name: e && e.name, message: String(e && e.message ? e.message : e) }, log: r.log, ms: r.ms }; }
  }
  const peakExtra = MemDiag.windowStop();
  Debug.gc();
  const mem = { before, after: { ...MemDiag.info(), xs: MemDiag.xs() }, peakExtra, parser: MemDiag.parserPeak(), stackFree: MemDiag.stack() };
  lastJob = { id, name, ok: r.ok, at: ms(), ms: r.ms, via: r.via, cursor: jc ? jc.kind : undefined, error: r.error, devScripts: r.devScripts, mem };
  if (!r.ok && r.error.phase === "memory") {
    if (r.error.free === undefined) Object.assign(r.error, { free: before.free, minFree: mem.after.minFree, peakExtra, message: r.error.message + memLine(before, peakExtra) });
    return memoryReply(req, id, name, r.error, mem, r.log);
  }
  if (!r.ok) {
    log(`job ${id} "${name}": ${r.error.phase} error: ${r.error.message}${r.error.line ? " (line " + r.error.line + ")" : ""}`);
    return { status: 400, body: { ...lastJob, log: r.log } };
  }
  const expect = req.expect && req.expect.lines > 0 ? { lines: Number(req.expect.lines) } : undefined;   // v93: for a progress %
  loaded = { id, name, source: "job", via: r.via, printer: r.printer, jc, expect };
  log(`job ${id} "${name}": compiled in ${r.ms} ms via ${r.via}, ${jc.kind} cursor, peak +${peakExtra} B`);
  let started;
  if (req.start !== false) {
    started = startStream(req.mode === "free" ? "free" : "paced", num(req.baud, cfg.baud), num(req.inflight, cfg.inflight), {});
  }
  return { status: 200, body: { ...lastJob, log: r.log, started, status: status() } };
}
const memLine = (before, peakExtra) => before.free >= 0 ? ` (system heap ${kb1(before.free)} free before, ${peakExtra >= 0 ? kb1(peakExtra) + " taken at the peak, " : ""}low-water ${kb1(MemDiag.info().minFree)} since boot)` : "";
/**
 * A job that does not fit: if a restart would give the compile enough heap (jobFresh, not already after a restart,
 * the XS heaps grew since boot), save it to flash, answer 202 and restart; after() compiles it again on the fresh
 * heap (job.last in /status). Otherwise 503 with the numbers.
 */
function memoryReply(req, id, name, error, mem, jobLog) {
  const fresh = freshFree();
  const need = error.need ? error.need + cfg.jobMargin : 0;
  const helps = fresh >= 0 && (!need || fresh >= need) && fresh - MemDiag.info().free >= 4096;
  if (cfg.jobFresh && !req.afterRestart && helps && store) {
    try {
      const fs = fsFile(cfg.scriptRoot);
      fs.remove(PENDING);
      const w = fs.open(PENDING);
      w.write(new Uint8Array(ArrayBuffer.fromString(JSON.stringify({ ...req, afterRestart: true, restartOf: { id, bootId } }))));
      w.close();
      lastJob = { id, name, ok: false, pending: true, at: ms(), error: { ...error, message: error.message + `; restarting to compile on a fresh heap (~${kb1(fresh)} free)` }, mem };
      log(`job ${id} "${name}": ${lastJob.error.message}`);
      Timer.set(() => { log("job: restart (fresh heap)"); MemDiag.restart(); }, 700);
      return { status: 202, body: { ...lastJob, restarting: true, freshFree: fresh, bootId, log: jobLog } };
    } catch (e) { log(`job ${id}: cannot save the job for a restart: ${e}`); }
  }
  const hint = req.afterRestart ? " (already on a fresh heap: make the script smaller, or send its G-code)"
    : fresh >= 0 ? ` (a restart would give ~${kb1(fresh)}: not enough; send the G-code instead)` : "";
  lastJob = { id, name, ok: false, at: ms(), error: { ...error, message: error.message + hint }, mem };
  log(`job ${id} "${name}": memory: ${lastJob.error.message}`);
  return { status: 503, body: { ...lastJob, log: jobLog } };
}
/** after(): a job saved before a restart (memoryReply) is compiled now, once (the file is removed first) */
function runPendingJob() {
  let text;
  try { const fs = fsFile(cfg.scriptRoot); text = fs.read(PENDING); fs.remove(PENDING); } catch (e) { return; }
  log(`job: compiling the job saved before the restart (${text.length} B), heap ${JSON.stringify(MemDiag.info())}`);
  postJob(text).then((r) => log(`job: after the restart: HTTP ${r.status}${r.body && r.body.ok ? " ok" : ""}`), (e) => log(`job: after the restart: ${e && e.message}`));
}
/**
 * v94: the app's G-code in flash.
 *   GET    /gcode                         {ok, files: [{name, size, lines}], total, used, maxBytes}
 *   PUT    /gcode/<name>.gcode[?start=1&mode=paced|free&baud=&n=]   upload (replaces every stored G-code file),
 *                                         load it as the job; start=1 also starts the stream
 *   POST   /gcode/<name>.gcode[?mode=&baud=&n=]   load the stored file and start the stream
 *   DELETE /gcode/<name>.gcode
 * Uploads are refused (409) while a stream runs or a job compiles: flash writes stall the event loop.
 */
function gcodeRoute(request, hdrs) {
  const m = request.method, p = request.path;
  if (!gstore) return jsonRoute(503, { ok: false, error: "G-code store unavailable (see the boot log)" }, hdrs);
  const listing = () => {
    const i = gstore.info();
    return { ok: true, files: gstore.list().map((e) => ({ ...e, lines: gmeta[e.name] ? gmeta[e.name].lines : undefined })), total: i.total, used: i.used, maxBytes: gstore.maxScript };
  };
  if (p === "/gcode" || p === "/gcode/") {
    if (m !== "GET") return jsonRoute(405, { ok: false, error: "GET /gcode" }, hdrs);
    return jsonRoute(200, listing(), hdrs);
  }
  const raw = decodeURIComponent(p.slice("/gcode/".length));
  if (!/\.gcode$/i.test(raw)) return jsonRoute(404, { ok: false, error: "use /gcode/<name>.gcode" }, hdrs);
  let name;
  try { name = gstore.name(raw); } catch (e) { return jsonRoute(400, { ok: false, error: e.message }, hdrs); }
  const q = query(request.query);
  const start = () => startStream(q.mode === "free" ? "free" : "paced", num(q.baud, cfg.baud), num(q.n, cfg.inflight), {});
  if (m === "DELETE") {
    if (streamBusy()) return jsonRoute(409, { ok: false, error: streamBusy() }, hdrs);
    if (!gstore.exists(name)) return jsonRoute(404, { ok: false, error: "no G-code " + JSON.stringify(name + ".gcode") }, hdrs);
    dropGcode();
    gstore.remove(name);
    saveGmeta();
    log(`gcode: deleted ${name}.gcode`);
    return jsonRoute(200, { ...listing(), deleted: name }, hdrs);
  }
  if (m === "POST") {
    if (streamBusy()) return jsonRoute(409, { ok: false, error: streamBusy() }, hdrs);
    if (compiling) return jsonRoute(409, { ok: false, error: "compiling a job" }, hdrs);
    try { loadGcode(name); } catch (e) { return jsonRoute(e.status || 400, { ok: false, error: e.message }, hdrs); }
    const started = q.start === "0" ? undefined : start();
    return jsonRoute(200, { ok: true, name: name + ".gcode", started, status: status() }, hdrs);
  }
  if (m === "PUT") {
    return bodyRoute(request, {
      maxBytes: gstore.maxScript,
      begin(length) {
        if (streamBusy()) throw httpError(409, streamBusy());
        if (compiling) throw httpError(409, "compiling a job");
        dropGcode();   // its file is about to be replaced
        let w;
        try { w = gstore.begin(name, length); } catch (e) { throw httpError(/full/.test(e.message) ? 507 : 400, e.message); }
        const t0 = ms();
        let lines = 0, last = 10;
        log(`gcode: receiving ${name}.gcode (${length} B)`);
        return {
          chunk(view) {
            for (let i = 0, n = view.length; i < n; i++) if (view[i] === 10) lines++;
            if (view.length) last = view[view.length - 1];
            w.write(view);
          },
          end() {
            const r = w.commit();
            if (last !== 10 && r.size) lines++;
            gmeta[name] = { lines, size: r.size };
            saveGmeta();
            const el = ms() - t0;
            log(`gcode: saved ${name}.gcode (${r.size} B, ${lines} lines) in ${el} ms`);
            loadGcode(name);
            const started = q.start === "1" ? start() : undefined;
            return { status: 200, body: { ok: true, name: name + ".gcode", size: r.size, lines, ms: el, started, ...listing(), status: status() } };
          },
          abort() { w.abort(); },
        };
      },
    }, hdrs);
  }
  return jsonRoute(405, { ok: false, error: "PUT, POST or DELETE /gcode/<name>.gcode" }, hdrs);
}
function storeOrThrow() { if (!store) throw httpError(503, "script store unavailable (see the boot log)"); return store; }
function scriptsRoute(request, hdrs) {
  const m = request.method;
  const p = request.path;
  if (p === "/scripts" || p === "/scripts/") {
    if (m !== "GET") return jsonRoute(405, { ok: false, error: "GET /scripts" }, hdrs);
    const s = storeOrThrow();
    return jsonRoute(200, { ok: true, ...s.info(), scripts: s.list() }, hdrs);
  }
  const raw = decodeURIComponent(p.slice("/scripts/".length));
  if (!/\.js$/.test(raw)) return jsonRoute(404, { ok: false, error: "use /scripts/<name>.js" }, hdrs);
  const s = storeOrThrow();
  if (m === "GET") {
    const text = s.read(raw);
    if (text === undefined) return jsonRoute(404, { ok: false, error: "no script " + JSON.stringify(raw) }, hdrs);
    return textRoute(200, "text/javascript; charset=utf-8", text, hdrs);
  }
  if (m === "DELETE") {
    if (streamBusy()) return jsonRoute(409, { ok: false, error: streamBusy() }, hdrs);
    if (!s.exists(raw)) return jsonRoute(404, { ok: false, error: "no script " + JSON.stringify(raw) }, hdrs);
    s.remove(raw);
    log(`scripts: deleted ${raw}`);
    return jsonRoute(200, { ok: true, deleted: raw, ...s.info() }, hdrs);
  }
  if (m === "PUT") {
    return bodyRoute(request, {
      maxBytes: s.maxScript,
      begin(length) {
        if (streamBusy()) throw httpError(409, streamBusy());
        if (compiling) throw httpError(409, "compiling a job");
        let w;
        try { w = s.begin(raw, length); } catch (e) { throw httpError(/full/.test(e.message) ? 507 : 400, e.message); }
        return {
          chunk(view) { w.write(view); },
          end() {
            const r = w.commit();
            log(`scripts: saved ${r.name} (${r.size} B)`);
            return { status: 200, body: { ok: true, ...r, ...s.info() } };
          },
          abort() { w.abort(); },
        };
      },
    }, hdrs);
  }
  return jsonRoute(405, { ok: false, error: "GET, PUT or DELETE /scripts/<name>.js" }, hdrs);
}
function apiRoute(request) {
  const origin = request.headers.get("origin");
  const c = cors(origin, cfg.corsOrigins);
  const hdrs = c || [];
  const m = request.method;
  const p = request.path;
  const api = p === "/job" || p === "/scripts" || p.startsWith("/scripts/") || p === "/status" || p === "/gcode" || p.startsWith("/gcode/");
  if (m === "OPTIONS") {
    if (!api || !c) return textRoute(403, "text/plain", "origin not allowed (config corsOrigins)\n");
    return textRoute(204, "text/plain", "", [...c, ...PREFLIGHT]);
  }
  if (origin && !c && m !== "GET") return jsonRoute(403, { ok: false, error: "origin " + origin + " not allowed (config corsOrigins)" });
  if (p === "/job") {
    if (m === "GET") return jsonRoute(200, jobStatus(), hdrs);
    if (m !== "POST") return jsonRoute(405, { ok: false, error: "POST /job" }, hdrs);
    const ct = request.headers.get("content-type") || "";
    if (!/^application\/json\b/i.test(ct)) return jsonRoute(415, { ok: false, error: "content-type: application/json required" }, hdrs);
    return bodyRoute(request, {
      maxBytes: cfg.maxJob + 4096,
      begin() {
        if (streamBusy()) throw httpError(409, streamBusy());
        if (compiling) throw httpError(409, "already compiling job " + JSON.stringify(compiling));
        const body = utf8Collector(cfg.maxJob + 4096);
        return { chunk: body.chunk, end: () => postJob(body.text()) };
      },
    }, hdrs);
  }
  if (p === "/scripts" || p.startsWith("/scripts/")) return scriptsRoute(request, hdrs);
  if (p === "/gcode" || p.startsWith("/gcode/")) return gcodeRoute(request, hdrs);
  if (p === "/status" && m === "GET" && c) return jsonRoute(200, status(), hdrs);
  return undefined;
}
function startHttp() {
  try {
    new HTTPServer({
      socket: { io: Listener },
      port: cfg.httpPort,
      onRoute(request) {
        try {
          const a = apiRoute(request);
          if (a !== undefined) return a;
          if (request.method !== "GET") return jsonRoute(405, { ok: false, error: request.method + " " + request.path + ": not supported" });
          return handleRoute(request);
        }
        catch (e) { log(`http ${request.path}: ${e}`); return json({ error: String(e && e.message ? e.message : e) }); }
      },
    });
    log(`http: listening on port ${cfg.httpPort}, bootId ${bootId}, uartDriver ${cfg.uartDriver}`);
  } catch (e) { log(`http: ${e}`); }
}
const GUARDED = { "/square": 1, "/pinread": 1, "/loopback": 1, "/fifoprobe": 1, "/uartclk": 1, "/uartregs": 1, "/rxtest": 1, "/reopen": 1, "/wificycle": 1 };
function handleRoute(request) {
  const p = request.path;
  if (GUARDED[p]) {
    const q = query(request.query);
    if (q.boot !== bootId) return json({ error: "stale or missing boot id: reload the page, or add &boot=" + bootId + " (also in /status)", bootId });
  }
  if (p === "/") return route("text/html", PAGE);
  if (p === "/app" || p === "/app/" || p === "/app/download") return appRoute.handle(request);
  if (p === "/status") return json(status());
  if (p === "/stop") { if (stream) stream.stop(); stopUartTest(); dumpRx("stop"); diag.stop(); return json(status()); }
  if (p === "/start") {
    const q = query(request.query);
    if (q.gcode !== undefined) {   // v94: /start?gcode=<name>&mode=paced: stream a stored G-code file
      if (stream && stream.state === RUNNING) return json({ error: "running", ...status() });
      if (!gstore) return json({ error: "G-code store unavailable" });
      try { loadGcode(q.gcode); } catch (e) { return json({ error: e.message }); }
    }
    const mode = q.mode === "free" ? "free" : "paced";
    const r = startStream(mode, num(q.baud, cfg.baud), num(q.n, cfg.inflight), q);
    return json({ ...r, ...status() });
  }
  if (p === "/reopen") {
    const q = query(request.query);
    const r = reopenPort(num(q.baud, cfg.baud), Math.max(1, Math.min(10, num(q.n, 1))), q);
    return json({ ...r, ...status() });
  }
  if (p === "/wificycle") {
    const q = query(request.query);
    const r = cycleWiFi({
      preDisconnect: q.preDisconnect === "1" ? 1 : 0,
      idfLog: q.idfLog === "1" ? 1 : cfg.wifiLog,
      attemptTimeoutMs: q.attemptTimeout !== undefined ? num(q.attemptTimeout, 0) : cfg.wifiAttemptMs,
      retryMs: q.retryMs !== undefined ? num(q.retryMs, 0) : cfg.wifiRetryMs,
    });
    return json({ ...r, ...status() });
  }
  if (p === "/uarttest") {
    const q = query(request.query);
    const r = startUartTest(num(q.baud, cfg.baud), q);
    return json({ ...r, ...status() });
  }
  if (p === "/square" || p === "/pinread" || p === "/loopback" || p === "/fifoprobe" || p === "/regs" || p === "/uartclk" || p === "/uartregs" || p === "/rxtest") {
    const q = query(request.query);
    const r = diag[p.slice(1)](q);
    return json({ ...r, status: status() });
  }
}

// ---- 3. Wi-Fi (retry, scan on first failure, do not block boot forever) ----
const wifiSsid = (wifiLocal && wifiLocal.ssid) || config.ssid;
const wifiPassword = (wifiLocal && wifiLocal.password !== undefined && wifiLocal.password !== null)
  ? wifiLocal.password : config.password;
let wifiInfo = { state: wifiSsid ? "connecting" : "off" };
let wifiHandle = null;
let afterRan = false, httpStarted = false, wifiTestsRan = false;

function startHttpOnce() {
  if (httpStarted) return;
  httpStarted = true;
  startHttp();
}
function runWifiUpTestsThen(done) {
  if (wifiTestsRan || !cfg.bootTests) { wifiTestsRan = true; if (done) done(); return; }
  if (stream && stream.state === RUNNING) {
    log("wifi: up; deferring wifi-up tests until the stream finishes");
    if (done) done();
    return;
  }
  wifiTestsRan = true;
  const h = sampleHeap();
  if (h.free > 0 && h.free < 40000) log(`wifi: WARNING system free ${h.free} B < 40000 after connect; lower creation.chunk / heap in manifest.json`);
  gcTest("wifi-up");
  genTest("wifi-up", TESTBYTES, () => { if (done) done(); });
}
function onFirstIp() {
  const port = cfg.httpPort === 80 ? "" : ":" + cfg.httpPort;
  if (wifiInfo.ip) log(`wifi: open http://${wifiInfo.ip}${port}/`);
  startHttpOnce();
  runWifiUpTestsThen(() => after());
}
function onLaterIp() {
  const port = cfg.httpPort === 80 ? "" : ":" + cfg.httpPort;
  if (wifiInfo.ip) log(`wifi: reconnected, open http://${wifiInfo.ip}${port}/`);
  startHttpOnce();
}

function after() {
  if (afterRan) return;
  afterRan = true;
  if (wifiInfo.state === "up") startHttpOnce();
  readyXs = MemDiag.xs();
  runPendingJob();
  log(`ready: heap ${JSON.stringify(sampleHeap())} peak ${JSON.stringify({ chunk: peak.chunk, slot: peak.slot, minFree: peak.minFree === Infinity ? -1 : peak.minFree })}`);
  if (cfg.mode === "paced" || cfg.mode === "free") startStream(cfg.mode, cfg.baud, cfg.inflight);
  else if (cfg.mode === "uarttest") startUartTest(cfg.baud);
  else if (cfg.mode === "loopback" || cfg.mode === "loopback-internal" || cfg.mode === "fifoprobe" || cfg.mode === "regs" || cfg.mode === "uartregs" || cfg.mode === "rxtest" ||
    cfg.mode === "square" || cfg.mode === "square-burst" || cfg.mode === "pinread") {
    const m = cfg.mode;
    const r = m === "loopback-internal" ? diag.loopback({ internal: "1" }) : m === "square-burst" ? diag.square({ burst: "1" }) :
      m === "fifoprobe" ? diag.fifoprobe({ baud: "9600" }) : diag[m]({});
    log(`autostart ${m}: ${JSON.stringify(r)}`);
  }
  else log("waiting for GET /start?mode=paced|free, /uarttest, /loopback, /square ... (or mcconfig ... autostart=paced|uarttest|loopback|loopback-internal|fifoprobe|regs|uartregs|rxtest|square|square-burst|pinread)");
}

function wifiOpts(extra) {
  extra = extra || {};
  return {
    WiFi, Timer, now: ms, log, WifiDiag,
    ssid: wifiSsid, password: wifiPassword, info: wifiInfo,
    preDisconnect: extra.preDisconnect !== undefined ? extra.preDisconnect : cfg.wifiPreDisconnect,
    idfLog: extra.idfLog !== undefined ? extra.idfLog : cfg.wifiLog,
    attemptTimeoutMs: extra.attemptTimeoutMs !== undefined ? extra.attemptTimeoutMs : cfg.wifiAttemptMs,
    retryMs: extra.retryMs !== undefined ? extra.retryMs : cfg.wifiRetryMs,
    onUp: onFirstIp, onReup: onLaterIp, onDown: () => {}, onTimeout: after,
  };
}
function beginWiFi(extra) {
  return startWiFi(wifiOpts(extra));
}
function cycleWiFi(extra) {
  if (wifiHandle && wifiHandle.close) wifiHandle.close();
  wifiInfo.state = wifiSsid ? "connecting" : "off";
  wifiInfo.attemptsLog = [];
  wifiInfo.events = [];
  wifiInfo.attempts = 0;
  wifiInfo.ip = undefined;
  wifiInfo.connectMs = undefined;
  wifiInfo.firstAttemptAssociated = undefined;
  wifiHandle = beginWiFi(extra);
  log("wifi: cycle" + (extra && extra.preDisconnect ? " (pre-disconnect)" : ""));
  return { ok: true, preDisconnect: !!(extra && extra.preDisconnect), idfLog: !!(extra && extra.idfLog), attemptTimeoutMs: (extra && extra.attemptTimeoutMs) || 0, retryMs: extra && extra.retryMs !== undefined ? extra.retryMs : cfg.wifiRetryMs };
}

// ---- boot chain ----
const TESTBYTES = num(config.testBytes, 96 * 1024);
Timer.set(guard(() => {
  if (!cfg.bootTests) { wifiHandle = beginWiFi({}); return; }
  gcTest("no-wifi");
  genTest("no-wifi", TESTBYTES, () => {
    wifiHandle = beginWiFi({});
  });
}), 100);

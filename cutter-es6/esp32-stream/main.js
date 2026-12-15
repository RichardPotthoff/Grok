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
 *      v94: a job that does not fit the heap is saved to flash and compiled after a restart (fresh heap)
 *      v95: a restart (Wi-Fi disconnected first) when a job's stream ends, and before a job while a previous job
 *      is still loaded; the last job / stream result is kept in flash across the restart
 *      v107g: GET /sync (WebSocket, ?bin=1 binary frames) pushes the progress traits; GET /progress has them all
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
import { lineQueue, sinkOf, exchange } from "es6-cb/app-sink";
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
import { jobCursor } from "job-cursor";
import { makeScriptStore, scriptName } from "script-store";
import { fsFile } from "fs-file";
import MemDiag from "memdiag";
import { bodyRoute, jsonRoute, textRoute, cors, PREFLIGHT } from "http-body";
import wifiLocal from "wifi-local";
import WebSocketClient from "embedded:network/websocket/client";
import WebSocketHandshake from "embedded:network/http/server/route/ws/handshake";
import { makeSyncHub } from "sync-ws";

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
  // v94: compile pre-check margin, "compile with a fresh heap" (restart; jobFresh=0: never)
  jobMargin: num(config.jobMargin, 8192), jobFresh: config.jobFresh !== "0",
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
let port = null, stream = null, ring = null, lastLog = 0, startHeap = null, streamEnd = null, streamJob = null, lastStats = null;
let portKey = "";
// v104: where the stream's lines go (POST /job sink): "uart", "app" (loopback to the app's PrinterSim through
// POST /gcode/exchange) or "both" (UART2 plus a drop-oldest copy for the app's 3D view); appQ: that line queue
let sink = "uart", appQ = null, rxScratch = null, jobHash = "";   // v107e: jobHash = the app's id of the job (POST /job hash), reported in /status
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
function startStream(mode, baud, inflight, q, sinkMode) {
  if (stream && stream.state === RUNNING) return { error: "running" };
  diag.stop();
  sink = sinkOf(sinkMode);
  if (sink === "app") closePort();
  else openPortFor(uartOpts(baud, q));
  appQ = sink === "uart" ? null : lineQueue(2048, sink === "both");   // ~64 duck lines
  if (sink !== "uart" && !rxScratch) rxScratch = new Uint8Array(64);
  const L = ensureLoaded();
  L.jc.reset();
  ring = gcodeRing(L.printer, L.jc.cursor, { ring: cfg.ring, now: ms, next: L.jc.next });
  streamJob = { name: L.name, source: L.source || "job", cursor: L.jc.kind };
  startHeap = heap();
  sampleGc();
  const gcStream0 = gcState.total;
  startHeap = { ...startHeap, gcAcc: gcStream0 };
  resetGap();
  streamEnd = null;
  stopUartTest();
  const r0 = ring, q0 = appQ, pw = port && port.write;
  const write = sink === "app" ? (pos, k) => q0.write(pos, k, r0.buf)
    : sink === "both" ? (pos, k) => {
      const r = pw(pos, k), n = r === true ? k : r > 0 ? (r > k ? k : r | 0) : 0;
      if (n > 0) q0.write(pos, n, r0.buf);
      return r;
    }
    : pw;
  stream = uartStream(ring, { write, defer: (fn) => Timer.set(guard(fn), 0), later: (fn, ms) => Timer.set(guard(fn), ms), now: ms,
      warn: (text) => log("WARN " + text), diag: () => (port ? port.rxState() : null) },
    { mode, inflight, sliceMs: cfg.sliceMs, hash: cfg.hash, ackTimeoutMs: num(q && q.ackTimeout, cfg.ackTimeoutMs), stuckMs: num(q && q.stuck, cfg.stuckMs),
      onDone: guard((s) => {
      // freeze the loop-gap and GC figures of the stream itself; what happens afterwards (HTTP, /status, GC) is counted separately
      sampleGc();
      streamEnd = { maxLoopGapMs: beat.maxGap, gcDuringStream: gcState.total - gcStream0, endGc: gcState.total };
      resetGap();
      log(streamEndLine(s.state));   // v96: a short line (was the whole /status JSON + the rx dump: minFree 60 B on the board)
      if (cfg.device && config.exitWhenDone === "1") Timer.set(guard(() => platformExit(0)), 2000);   // let the pty drain
      // v95: a job's stream is over (done / stopped): restart for a fresh heap (~90 KB) for the next job
      else if (cfg.jobFresh && streamJob && streamJob.source === "job") restartSoon(`stream ${s.state}: restart (fresh heap for the next job)`, 1500);
    }) });
  if (sink === "app") {
    stream.start();
    log(`stream start: mode=${mode}${mode === "paced" ? " inflight=" + inflight : ""} ring=${cfg.ring} sink=app (POST /gcode/exchange)`);
    return { ok: true, sink };
  }
  port.attach(ring, stream);     // also throws away what the previous run left in the receive FIFO (pointer based)
  const fl = port.rxFlush, f0 = port.rxState(), cf = port.rxConf();
  log(`rx flush at start: ${fl ? `discarded ${fl.discarded} B in ${fl.reads} reads staleCnt ${fl.staleCnt} residual ${fl.residual}` : "n/a"}; fifo ${f0 ? `cnt ${f0.cnt} rd ${f0.rd} wr ${f0.wr}` : "n/a"}; conf ${JSON.stringify(cf)}; gate=${port.driver === "idf" ? "idf" : port.diag.rxFix ? "pointers" : "count (rxfix=0 diagnostic)"}`);
  stream.start();
  log(`stream start: mode=${mode} baud=${baud}${mode === "paced" ? " inflight=" + inflight : ""} ring=${cfg.ring} slice=${cfg.sliceMs} ms uart${port.portNo} tx=GPIO${port.tx} rx=GPIO${port.rx} driver=${port.driver} route=${port.route} txoe=${port.diag.txoe}${sink === "both" ? " sink=both" : ""}`);
  return { ok: true, sink };
}
/** v96: the console line when a stream ends: the /status and smoke-test fields only, built in pieces (little allocation) */
function streamEndLine(state) {
  const s = stream ? stream.stats() : lastStats || {};
  const h = sampleHeap(), md = MemDiag.info(), xs = MemDiag.xs();
  const j = jobStatus();
  const l = j.last ? `${JSON.stringify(j.last.name)} ${j.last.ok ? "ok" : "error"}` : "none";
  return `stream ${state}: state=${s.state} lines=${s.lines} bytes=${s.bytes} acks=${s.acks} fnv=${s.fnv}` +
    ` memdiag free=${md.free} largest=${md.largest} minFree=${md.minFree} xs slot=${xs.slotUsed}/${xs.slotHeld} chunk=${xs.chunkUsed}/${xs.chunkHeld}` +
    ` heap free=${h.free} peak slot=${peak.slot} chunk=${peak.chunk} job loaded=${JSON.stringify(j.loaded && j.loaded.name)} last=${l}` +
    (j.streaming ? ` streaming=${JSON.stringify(j.streaming.name)}` : "");
}
function status() {
  const s = stream ? stream.stats() : lastStats || { state: "idle" };
  const d = port ? port.diag : {};
  const h = sampleHeap();
  const ended = !!streamEnd && stream && stream.state !== RUNNING;     // v87: frozen when the stream ends
  return { bootId, ...s, sink, hash: jobHash || undefined, appQueue: appQ ? { lines: appQ.lines, bytes: appQ.bytes, dropped: appQ.dropped } : undefined, job: jobStatus(), memdiag: { ...MemDiag.info(), xs: MemDiag.xs(), stackFree: MemDiag.stack() }, baud: port ? port.baud : cfg.baud, maxLoopGapMs: ended ? streamEnd.maxLoopGapMs : beat.maxGap,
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
/** POST /job: {name?, script, printer?, start?: true, mode?: "paced"|"free", baud?, inflight?, sink?: "uart"|"app"|"both"} */
async function postJob(body) {
  if (streamBusy()) throw httpError(409, streamBusy());
  if (compiling) throw httpError(409, "already compiling job " + JSON.stringify(compiling));
  let req = body;
  if (typeof body === "string") {   // v96: /run passes the request object (no second copy of the script as JSON text)
    try { req = JSON.parse(body); } catch (e) { throw httpError(400, "body is not JSON: " + (e && e.message)); }
  }
  if (!req || typeof req !== "object") throw httpError(400, "body must be a JSON object");
  if (req.afterRestart) savedJobPending = false;
  else if (restarting()) return restartingReply();   // v96: a restart (with or without a saved job) is coming: keep the saved job
  const id = ++jobSeq;
  const name = typeof req.name === "string" && req.name ? req.name.slice(0, 64) : "job " + id;
  // v95: a previous job's design is still loaded (compile-only job, or anything left over): do not compile on that
  // heap (v94: a second job with ~45 KB free passed jobMinFree and hit "XS abort: memory full"); restart and compile
  // it on the fresh heap, as for a job that does not fit
  if (loaded && cfg.jobFresh && !req.afterRestart && store) {
    const r = restartForJob(req, id, name, { phase: "memory", name: "RangeError",
      message: `the previous job ${JSON.stringify(loaded.name)} is still loaded` }, undefined, undefined);
    if (r) return r;
  }
  compiling = name;
  loaded = null;
  releaseBuiltin();                    // the duck's cutter-cb state is ~30 KB; rebuilt on demand
  // v93: the finished stream still holds the previous job (ring -> cursor -> state) and the port holds the stream:
  // keep its numbers for /status, close the port (frees the UART driver buffers too; /start reopens it)
  if (stream) lastStats = stream.stats();
  closePort();
  stream = ring = null;
  appQ = null; sink = "uart";
  jobHash = typeof req.hash === "string" ? req.hash.slice(0, 16) : "";   // v107e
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
    const sk = sinkOf(req.sink);   // v104; loopback default inflight 32: one exchange round trip carries up to 32 lines
    started = startStream(req.mode === "free" ? "free" : "paced", num(req.baud, cfg.baud), num(req.inflight, sk === "app" ? 32 : cfg.inflight), {}, sk);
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
  if (helps) {
    const r = restartForJob(req, id, name, error, mem, jobLog);
    if (r) return r;
  }
  const hint = req.afterRestart ? " (already on a fresh heap: make the script smaller, or split off a library script on the device)"
    : fresh >= 0 ? ` (a restart would give ~${kb1(fresh)}: not enough; make the script smaller, or split off a library script on the device)` : "";
  lastJob = { id, name, ok: false, at: ms(), error: { ...error, message: error.message + hint }, mem };
  log(`job ${id} "${name}": memory: ${lastJob.error.message}`);
  return { status: 503, body: { ...lastJob, log: jobLog } };
}
/**
 * Save the job to flash (pending-job.json), answer 202 and restart; after() compiles it on the fresh heap.
 * null if it cannot (jobFresh=0, already after a restart, no store, flash write failed): the caller answers 503.
 */
function restartForJob(req, id, name, error, mem, jobLog) {
  if (!cfg.jobFresh || req.afterRestart || !store) return null;
  try {
    const fs = fsFile(cfg.scriptRoot);
    fs.remove(PENDING);
    const w = fs.open(PENDING);
    w.write(new Uint8Array(ArrayBuffer.fromString(JSON.stringify({ ...req, afterRestart: true, restartOf: { id, bootId } }))));
    w.close();
    const fresh = freshFree();
    lastJob = { id, name, ok: false, pending: true, at: ms(), error: { ...error, message: error.message + `; restarting to compile on a fresh heap${fresh >= 0 ? ` (~${kb1(fresh)} free)` : ""}` }, mem };
    log(`job ${id} "${name}": ${lastJob.error.message}`);
    savedJobPending = true;
    restartSoon("job: restart (fresh heap)", 700);
    return { status: 202, body: { ...lastJob, restarting: true, freshFree: fresh, bootId, log: jobLog } };
  } catch (e) { log(`job ${id}: cannot save the job for a restart: ${e}`); return null; }
}
const LAST = "last-result.json";   // v95: {lastJob, lastStats, streamJob} saved before a restart, shown by /status after it
function saveLastResult() {
  try {
    const fs = fsFile(cfg.scriptRoot);
    fs.remove(LAST);
    const w = fs.open(LAST);
    w.write(new Uint8Array(ArrayBuffer.fromString(JSON.stringify({ lastJob, lastStats: stream ? stream.stats() : lastStats, streamJob }))));
    w.close();
  } catch (e) { log(`restart: cannot save the last result: ${e}`); }
}
/** boot: the last job / stream result from before the restart (read once, then removed) */
function restoreLastResult() {
  let text;
  try { const fs = fsFile(cfg.scriptRoot); text = fs.read(LAST); fs.remove(LAST); } catch (e) { return; }
  try {
    const o = JSON.parse(text);
    if (!lastJob && o.lastJob) lastJob = o.lastJob;
    if (!lastStats && o.lastStats) lastStats = o.lastStats;
    if (!streamJob && o.streamJob) streamJob = o.streamJob;
    log(`restart: last result restored (${o.lastJob ? "job " + JSON.stringify(o.lastJob.name) : "no job"}${o.lastStats ? ", stream " + o.lastStats.state : ""})`);
  } catch (e) { log(`restart: bad ${LAST}: ${e}`); }
}
let restartArmed = false;
let savedJobPending = false;   // v96: a job is saved in pending-job.json (restart coming, or booted and not compiled yet)
/** v95: restart cleanly: save the last result, disconnect Wi-Fi (the access point sees the station leave), then esp_restart */
function restartSoon(why, delayMs) {
  if (restartArmed) return;
  restartArmed = true;
  saveLastResult();
  Timer.set(() => {
    try { if (wifiHandle && wifiHandle.leave) wifiHandle.leave(); } catch (e) { log("wifi: leave: " + e); }
    Timer.set(() => { log(why); MemDiag.restart(); }, 500);
  }, delayMs);
}
// v96: a job saved before the restart: from module start (HTTP can be up before after()) until it is compiled, new
// /job and /run requests are refused (503 restarting), so they cannot overwrite it
try { savedJobPending = fsFile(cfg.scriptRoot).list().some((e) => e.file === PENDING); } catch (e) {}
const restarting = () => restartArmed || savedJobPending;
const restartingReply = () => ({ status: 503, body: { ok: false, error: { phase: "restarting",
  message: "the board is restarting" + (savedJobPending ? " to compile the saved job" : "") + "; try again after the new boot" }, bootId } });
/** after(): a job saved before a restart (memoryReply) is compiled now, once (the file is removed first) */
function runPendingJob() {
  let text;
  try { const fs = fsFile(cfg.scriptRoot); text = fs.read(PENDING); fs.remove(PENDING); } catch (e) { savedJobPending = false; return; }
  savedJobPending = false;   // this call compiles it
  log(`job: compiling the job saved before the restart (${text.length} B), heap ${JSON.stringify(MemDiag.info())}`);
  postJob(text).then((r) => log(`job: after the restart: HTTP ${r.status}${r.body && r.body.ok ? " ok" : ""}`), (e) => log(`job: after the restart: ${e && e.message}`));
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
/** v96: a JSON reply whose status/body come from a promise ({status, body} or a thrown Error with .status) */
function asyncJsonRoute(promise, headers) {
  let data = null, pos = 0;
  return {
    onResponse(response) {
      const conn = this;
      const send = (st, obj) => {
        data = ArrayBuffer.fromString(JSON.stringify(obj));
        response.status = st;
        response.headers.set("content-type", "application/json");
        response.headers.set("content-length", data.byteLength);
        response.headers.set("cache-control", "no-store");
        if (headers) for (const [k, v] of headers) response.headers.set(k, v);
        conn.respond(response);
      };
      promise.then((v) => send((v && v.status) || 200, v && v.body !== undefined ? v.body : v),
        (e) => send((e && e.status) || 500, { ok: false, error: String(e && e.message !== undefined ? e.message : e) }));
    },
    onWritable(count) {
      const n = Math.min(count, data.byteLength - pos);
      if (n > 0) { this.write(new Uint8Array(data, pos, n)); pos += n; }
    },
  };
}
const RUN_PRINTER = { temp: "temp", bed: "bed", filament: "filament", filamentDiameter: "filament", nozzle: "nozzle" };
/** v96: GET /run?name=<saved script>[&temp=&bed=&filament=&nozzle=&mode=paced|free&baud=&inflight=&start=0&sink=uart|app|both]
 *  runs /scripts/<name>.js as the main job, as if its text had been POSTed to /job */
function runRoute(request, hdrs) {
  if (request.method !== "GET") return jsonRoute(405, { ok: false, error: "GET /run?name=<saved script>" }, hdrs);
  const q = query(request.query);
  if (!q.name) return jsonRoute(400, { ok: false, error: "use /run?name=<saved script>" }, hdrs);
  if (streamBusy()) return jsonRoute(409, { ok: false, error: streamBusy() }, hdrs);
  if (compiling) return jsonRoute(409, { ok: false, error: "already compiling job " + JSON.stringify(compiling) }, hdrs);
  if (restarting()) { const r = restartingReply(); return jsonRoute(r.status, r.body, hdrs); }
  const s = storeOrThrow();
  const text = s.read(q.name);
  if (text === undefined) return jsonRoute(404, { ok: false, error: "no script " + JSON.stringify(q.name) }, hdrs);
  const req = { name: scriptName(q.name), script: text, start: !(q.start === "0" || q.start === "false") };
  const printer = {};
  for (const k in RUN_PRINTER) if (q[k] !== undefined && q[k] !== "" && Number.isFinite(Number(q[k]))) printer[RUN_PRINTER[k]] = Number(q[k]);
  if (Object.keys(printer).length) req.printer = printer;
  if (q.mode !== undefined) req.mode = q.mode;
  if (q.baud !== undefined) req.baud = q.baud;
  if (q.inflight !== undefined) req.inflight = q.inflight;
  if (q.sink !== undefined) req.sink = q.sink;
  log(`run: ${req.name}.js (${text.length} B) as a job${req.start ? "" : ", compile only"}`);
  return asyncJsonRoute(postJob(req), hdrs);
}
function apiRoute(request) {
  const origin = request.headers.get("origin");
  const c = cors(origin, cfg.corsOrigins, request.headers.get("host"), wifiInfo.ip);   // v95: same-origin (/app/) allowed
  const hdrs = c || [];
  const m = request.method;
  const p = request.path;
  const api = p === "/job" || p === "/run" || p === "/scripts" || p.startsWith("/scripts/") || p === "/status" || p === "/progress" || p === "/gcode/exchange" || p === "/sync";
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
  if (p === "/run") {   // v96: a GET that starts a job: only no Origin, or an allowed Origin (same origin / corsOrigins)
    if (origin && !c) return jsonRoute(403, { ok: false, error: "origin " + origin + " not allowed (config corsOrigins)" });
    return runRoute(request, hdrs);
  }
  if (p === "/scripts" || p.startsWith("/scripts/")) return scriptsRoute(request, hdrs);
  if (p === "/status" && m === "GET" && c) return jsonRoute(200, status(), hdrs);
  // v107f: the Mirror sync's poll. /status builds ~3 KB (stats(), memdiag, job) and polling it during a job ran the board out of memory
  // v107g: all progress traits (sync modes "poll" and "lean": the Printer panel uses them instead of /status while a job runs)
  if (p === "/progress" && m === "GET" && c) return jsonRoute(200, fillTraits({}), hdrs);
  // v107g: sync modes "ws-json" / "ws-bin" (?bin=1): one WebSocket, the board pushes the changed traits (sync-ws.js)
  if (p === "/sync") {
    if (m !== "GET") return jsonRoute(405, { ok: false, error: "GET /sync (WebSocket)" }, hdrs);
    if (origin && !c) return jsonRoute(403, { ok: false, error: "origin " + origin + " not allowed (config corsOrigins)" });
    // the SDK handshake answers a bad upgrade with a 400 without content-length, which never ends the connection: refuse plain GETs here
    if ((request.headers.get("upgrade") || "").toLowerCase() !== "websocket") return jsonRoute(400, { ok: false, error: "GET /sync is a WebSocket (ws://<board>/sync)" }, hdrs);
    const bin = query(request.query).bin === "1";
    return { ...WebSocketHandshake, onDone() { if (this.valid !== false) syncHub().attach(this.detach(), bin); } };   // valid: false = 400 sent
  }
  if (p === "/gcode/exchange") {   // v104: {rx?: [replies], maxLines?: 32} -> {ok, sink, state, done, lines, dropped?, stats}
    if (m !== "POST") return jsonRoute(405, { ok: false, error: "POST /gcode/exchange" }, hdrs);
    return bodyRoute(request, {
      maxBytes: 4096,
      begin() {
        const body = utf8Collector(4096);
        return { chunk: body.chunk, end: () => {
          let req = {};
          const t = body.text();
          if (t) { try { req = JSON.parse(t); } catch (e) { throw httpError(400, "body is not JSON"); } }
          return { status: 200, body: exchange(req, { sink, stream, queue: appQ, scratch: rxScratch }) };
        } };
      },
    }, hdrs);
  }
  return undefined;
}
/** v107g: the progress traits (es6/sync-schema.js) for GET /progress and the /sync WebSocket; no stats() object */
function fillTraits(o) {
  o.hash = jobHash; o.state = stream ? stream.state : "idle"; o.mode = stream ? stream.mode : "paced";
  o.lines = stream ? stream.linesSent : 0; o.acks = stream ? stream.acks : 0; o.bytes = stream ? stream.bytes : 0;
  o.z = stream ? stream.z : 0; o.free = get("System Free Memory");
  o.name = streamJob ? streamJob.name : loaded ? loaded.name : "";
  return o;
}
let hub = null;   // v107g: made on the first /sync request (sync-ws.js: one client at a time)
const syncHub = () => hub || (hub = makeSyncHub({ WebSocket: WebSocketClient, Timer, fill: fillTraits, log }));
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
  if (p === "/stop") { if (stream) stream.stop(); stopUartTest(); if (!restartArmed) dumpRx("stop"); diag.stop(); return json(status()); }   // v96: no rx dump before a restart
  if (p === "/start") {
    const q = query(request.query);
    const mode = q.mode === "free" ? "free" : "paced";
    const r = startStream(mode, num(q.baud, cfg.baud), num(q.n, cfg.inflight), q, q.sink);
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
  restoreLastResult();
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

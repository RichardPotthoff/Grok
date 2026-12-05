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
import { cutterCursor, cursorReset } from "es6-cb/cutter-cursor";
import { gcodeRing, DONE } from "es6-cb/gcode-ring";
import { uartStream, RUNNING } from "es6-cb/uart-stream";
import { openSerial } from "serial-io";
import { startWiFi } from "wifi-session";
import { newGcState, accumulateGc } from "gc-delta";
import wifiLocal from "wifi-local";

const log = (s) => trace(s + "\n");
const ms = () => Time.ticks;
const num = (v, d) => { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) ? n : d; };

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
Timer.repeat(() => {
  const t = ms();
  if (beat.last && t - beat.last > beat.maxGap) beat.maxGap = t - beat.last;
  beat.last = t;
  sampleGc();
}, 10);
const resetGap = () => { beat.maxGap = 0; beat.last = 0; };

// ---- configuration ----
const cfg = {
  baud: num(config.baud, 115200), mode: config.autostart || "", inflight: num(config.inflight, 4),
  sliceMs: num(config.sliceMs, 5), ring: num(config.ring, 2048), hash: config.hash !== "0",
  httpPort: num(config.httpPort, 80), device: config.serialDevice || "",
  tx: num(config.txPin, 17), rx: num(config.rxPin, 16),
};

// ---- 1. job ----
let job, printer, st;
let t = ms();
({ block: job, printer } = buildDuck());
const tBuild = ms() - t; t = ms();
st = cutterCbState(job);
log(`esp32-stream: build ${tBuild} ms, cutterCbState ${ms() - t} ms, heap ${JSON.stringify(sampleHeap())}`);
const cursor = cutterCursor(st);

// ---- 2. latency tests ----
function gcTest(label) {
  const T = [];
  for (let i = 0; i < 5; i++) { const a = ms(); Debug.gc(); T.push(ms() - a); }
  const r = { label, gcMs: T, maxMs: Math.max(...T), heap: sampleHeap() };
  log(`gc ${label}: ${T.join(" ")} ms (forced, x5)  heap ${JSON.stringify(r.heap)}`);
  return r;
}
/** the producer alone for `bytes` (thrown away) in sliceMs slices, as when streaming; then done() */
function genTest(label, bytes, done) {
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
    if (r !== DONE && g.produced < bytes) { Timer.set(step, 0); return; }
    const el = ms() - t0, h1 = sampleHeap();
    sampleGc();
    const res = { label, bytes: g.produced, lines: g.lines, ms: el, bytesPerSec: Math.round(g.produced * 1000 / el), slices, maxSliceMs: maxSlice, maxLoopGapMs: beat.maxGap, gc: gcState.total - gc0 };
    log(`gen ${label}: ${JSON.stringify(res)}`);
    results[label] = res;
    done();
  };
  Timer.set(step, 0);
}
const results = {};

// ---- streaming ----
let port = null, stream = null, ring = null, last = null, lastLog = 0, startHeap = null;
function startStream(mode, baud, inflight) {
  if (stream && stream.state === RUNNING) return { error: "running" };
  if (port && port.baud !== baud) { port.close(); port = null; }
  if (!port) port = openSerial(cfg.device ? { device: cfg.device, baud } : { port: 2, transmit: cfg.tx, receive: cfg.rx, baud });
  cursorReset(cursor);
  ring = gcodeRing(printer, cursor, { ring: cfg.ring, now: ms });
  startHeap = heap();
  sampleGc();
  const gcStream0 = gcState.total;
  startHeap = { ...startHeap, gcAcc: gcStream0 };
  resetGap();
  stopUartTest();
  stream = uartStream(ring, { write: port.write, defer: (fn) => Timer.set(fn, 0), later: (fn, ms) => Timer.set(fn, ms), now: ms },
    { mode, inflight, sliceMs: cfg.sliceMs, hash: cfg.hash, onDone: (s) => {
      last = status();
      log(`stream ${s.state}: ${JSON.stringify(last)}`);
      if (cfg.device && config.exitWhenDone === "1") Timer.set(() => platformExit(0), 2000);   // let the pty drain
    } });
  port.attach(ring, stream);
  stream.start();
  log(`stream start: mode=${mode} baud=${baud}${mode === "paced" ? " inflight=" + inflight : ""} ring=${cfg.ring} slice=${cfg.sliceMs} ms`);
  return { ok: true };
}
function status() {
  const s = stream ? stream.stats() : { state: "idle" };
  const d = port ? port.diag : {};
  const h = sampleHeap();
  return { ...s, baud: port ? port.baud : cfg.baud, maxLoopGapMs: beat.maxGap,
    gcDuringStream: startHeap ? gcState.total - startHeap.gcAcc : undefined,
    onWritable: s.onWritable, lastWritable: s.lastWritable,
    writes: s.writes, refused: s.refused, acks: s.acks,
    writeErrors: d.writeErrors || 0, lastWriteError: d.lastError || "",
    uart: d, uartTest: uartTestInfo(),
    heap: h, peak: { chunk: peak.chunk, slot: peak.slot, minFree: peak.minFree === Infinity ? -1 : peak.minFree },
    wifi: wifiInfo, tests: results };
}
Timer.repeat(() => {   // progress on the console every 10 s while streaming
  if (!stream || stream.state !== RUNNING) return;
  const s = stream.stats(), h = sampleHeap();
  const d = port ? port.diag : {};
  log(`progress: lines=${s.lines} bytes=${s.bytes} ${s.linesPerSec} lines/s ${s.bytesPerSec} B/s z=${s.z} maxSlice=${s.maxSliceMs} maxWriteGap=${s.maxWriteGapMs} maxLoopGap=${beat.maxGap} ms onWritable=${s.onWritable} last=${s.lastWritable} writes=${s.writes} refused=${s.refused} writeErrors=${d.writeErrors || 0} acks=${s.acks} heap ${JSON.stringify(h)}`);
}, 10000);


// ---- UART2 self-test (GET /uarttest, autostart=uarttest): one "uart2 test N\n" per second ----
let uartTest = null;
function uartTestInfo() {
  return uartTest ? { running: true, n: uartTest.n, baud: uartTest.baud } : { running: false };
}
function ensurePort(baud) {
  if (port && port.baud !== baud) { port.close(); port = null; }
  if (!port) port = openSerial(cfg.device ? { device: cfg.device, baud } : { port: 2, transmit: cfg.tx, receive: cfg.rx, baud });
  return port;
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
  log("uart test stop after " + uartTest.n + " lines");
  uartTest = null;
}
function startUartTest(baud) {
  if (stream && stream.state === RUNNING) return { error: "stream running; /stop first" };
  stopUartTest();
  ensurePort(baud);
  port.onRaw = (bytes, n) => { log("uart rx: " + rxText(bytes, n)); };
  const tick = () => {
    if (!uartTest) return;
    uartTest.n++;
    const line = "uart2 test " + uartTest.n + "\n";
    const ok = port.writeRaw(line);
    const d = port.diag;
    log("uart test " + uartTest.n + (ok ? " written" : " write refused") +
      (d.writeErrors ? " writeErrors=" + d.writeErrors + " " + d.lastError : "") +
      " onWritable=" + d.onWritable + " last=" + d.lastWritable);
  };
  uartTest = { n: 0, baud, timer: null };
  tick();
  uartTest.timer = Timer.repeat(tick, 1000);
  log("uart test start: baud=" + baud + " (jumper GPIO16 to GPIO17 for loopback, or watch the FTDI in tio)");
  return { ok: true, baud };
}

// ---- HTTP ----
const PAGE = `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>esp32-stream</title>
<style>body{font:15px -apple-system,sans-serif;margin:1em}pre{background:#eee;padding:.6em;white-space:pre-wrap}button{font-size:1em;margin:.2em}</style>
<h3>esp32-stream</h3><div><button onclick="go('/start?mode=paced')">start paced</button><button onclick="go('/start?mode=free')">start free</button><button onclick="go('/uarttest')">uart test</button><button onclick="go('/stop')">stop</button>
<select id=b><option>115200<option>230400<option>460800<option>921600</select></div><pre id=s>…</pre>
<script>function go(u){if(u.startsWith('/start')||u.startsWith('/uarttest'))u+=(u.indexOf('?')>=0?'&':'?')+'baud='+b.value;fetch(u).then(r=>r.json()).then(show)}
function show(j){s.textContent=JSON.stringify(j,null,1)}setInterval(()=>fetch('/status').then(r=>r.json()).then(show).catch(()=>{}),1000)</script>`;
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
function startHttp() {
  try {
    new HTTPServer({
      socket: { io: Listener },
      port: cfg.httpPort,
      onRoute(request) {
        if (request.method !== "GET") return;
        const p = request.path;
        if (p === "/") return route("text/html", PAGE);
        if (p === "/status") return json(status());
        if (p === "/stop") { if (stream) stream.stop(); stopUartTest(); return json(status()); }
        if (p === "/start") {
          const q = query(request.query);
          const mode = q.mode === "free" ? "free" : "paced";
          const r = startStream(mode, num(q.baud, cfg.baud), num(q.n, cfg.inflight));
          return json({ ...r, ...status() });
        }
        if (p === "/uarttest") {
          const q = query(request.query);
          const r = startUartTest(num(q.baud, cfg.baud));
          return json({ ...r, ...status() });
        }
      },
    });
    log(`http: listening on port ${cfg.httpPort}`);
  } catch (e) { log(`http: ${e}`); }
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
  if (wifiTestsRan) { if (done) done(); return; }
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
  log(`ready: heap ${JSON.stringify(sampleHeap())} peak ${JSON.stringify({ chunk: peak.chunk, slot: peak.slot, minFree: peak.minFree === Infinity ? -1 : peak.minFree })}`);
  if (cfg.mode === "paced" || cfg.mode === "free") startStream(cfg.mode, cfg.baud, cfg.inflight);
  else if (cfg.mode === "uarttest") startUartTest(cfg.baud);
  else log("waiting for GET /start?mode=paced|free or /uarttest (or mcconfig ... autostart=paced|uarttest)");
}

// ---- boot chain ----
const TESTBYTES = num(config.testBytes, 96 * 1024);
Timer.set(() => {
  gcTest("no-wifi");
  genTest("no-wifi", TESTBYTES, () => {
    wifiHandle = startWiFi({
      WiFi, Timer, now: ms, log,
      ssid: wifiSsid, password: wifiPassword,
      info: wifiInfo,
      onUp: onFirstIp,
      onReup: onLaterIp,
      onDown: () => {},
      onTimeout: after,
    });
  });
}, 100);

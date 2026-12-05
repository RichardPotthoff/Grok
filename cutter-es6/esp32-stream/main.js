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
 *   3. Wi-Fi station (config ssid / password from the mcconfig command line, never in the repo), IP on the
 *      console, heap after connect; then step 2 again with Wi-Fi up
 *   4. HTTP server (config httpPort, default 80): GET /  (page), /status (JSON), /start?mode=paced|free
 *      &baud=115200&n=4, /stop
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
Timer.repeat(() => {
  const t = ms();
  if (beat.last && t - beat.last > beat.maxGap) beat.maxGap = t - beat.last;
  beat.last = t;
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
  const h0 = heap(); let maxSlice = 0, slices = 0;
  resetGap();
  const t0 = ms();
  const step = () => {
    const a = ms();
    const r = g.produce(a + cfg.sliceMs);
    const d = ms() - a; if (d > maxSlice) maxSlice = d; slices++;
    g.consume(g.ready());
    if (r !== DONE && g.produced < bytes) { Timer.set(step, 0); return; }
    const el = ms() - t0, h1 = sampleHeap();
    const res = { label, bytes: g.produced, lines: g.lines, ms: el, bytesPerSec: Math.round(g.produced * 1000 / el), slices, maxSliceMs: maxSlice, maxLoopGapMs: beat.maxGap, gc: h1.gc - h0.gc };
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
  resetGap();
  stream = uartStream(ring, { write: port.write, defer: (fn) => Timer.set(fn, 0), now: ms },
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
  const h = sampleHeap();
  return { ...s, baud: port ? port.baud : cfg.baud, maxLoopGapMs: beat.maxGap,
    gcDuringStream: startHeap && h.gc >= 0 ? h.gc - startHeap.gc : undefined,
    heap: h, peak: { chunk: peak.chunk, slot: peak.slot, minFree: peak.minFree === Infinity ? -1 : peak.minFree },
    wifi: wifiInfo, tests: results };
}
Timer.repeat(() => {   // progress on the console every 10 s while streaming
  if (!stream || stream.state !== RUNNING) return;
  const s = stream.stats(), h = sampleHeap();
  log(`progress: lines=${s.lines} bytes=${s.bytes} ${s.linesPerSec} lines/s ${s.bytesPerSec} B/s z=${s.z} maxSlice=${s.maxSliceMs} maxWriteGap=${s.maxWriteGapMs} maxLoopGap=${beat.maxGap} ms heap ${JSON.stringify(h)}`);
}, 10000);

// ---- HTTP ----
const PAGE = `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>esp32-stream</title>
<style>body{font:15px -apple-system,sans-serif;margin:1em}pre{background:#eee;padding:.6em;white-space:pre-wrap}button{font-size:1em;margin:.2em}</style>
<h3>esp32-stream</h3><div><button onclick="go('/start?mode=paced')">start paced</button><button onclick="go('/start?mode=free')">start free</button><button onclick="go('/stop')">stop</button>
<select id=b><option>115200<option>230400<option>460800<option>921600</select></div><pre id=s>…</pre>
<script>function go(u){if(u.startsWith('/start'))u+='&baud='+b.value;fetch(u).then(r=>r.json()).then(show)}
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
        if (p === "/stop") { if (stream) stream.stop(); return json(status()); }
        if (p === "/start") {
          const q = query(request.query);
          const mode = q.mode === "free" ? "free" : "paced";
          const r = startStream(mode, num(q.baud, cfg.baud), num(q.n, cfg.inflight));
          return json({ ...r, ...status() });
        }
      },
    });
    log(`http: listening on port ${cfg.httpPort}`);
  } catch (e) { log(`http: ${e}`); }
}

// ---- 3. Wi-Fi ----
let wifiInfo = { state: config.ssid ? "connecting" : "off" };
function connectWiFi(then) {
  if (!config.ssid) { log("wifi: no ssid (mcconfig ... ssid=NAME password=SECRET)"); return then(false); }
  let doneOnce = false;
  const t0 = ms();
  const w = new WiFi({
    onChanged() {
      const c = this.connection;
      if (c >= 500) {
        if (wifiInfo.state === "up" && wifiInfo.ip === this.address) return;
        wifiInfo = { state: "up", ip: this.address, ssid: this.SSID, connectMs: ms() - t0 };
        const h = sampleHeap();
        log(`wifi: IP address ${this.address}  -> open http://${this.address}${cfg.httpPort === 80 ? "" : ":" + cfg.httpPort}/  (connect ${ms() - t0} ms, heap ${JSON.stringify(h)})`);
        if (h.free > 0 && h.free < 40000) log(`wifi: WARNING system free ${h.free} B < 40000 after connect; lower creation.chunk / heap in manifest.json`);
        if (!doneOnce) { doneOnce = true; then(true); }
      } else if (c <= 200 && wifiInfo.state !== "off") {
        log("wifi: disconnected");
        wifiInfo = { state: "down" };
        if (!doneOnce) { doneOnce = true; then(false); }
      }
    },
  });
  w.connect(config.password ? { SSID: config.ssid, password: config.password, secure: true } : { SSID: config.ssid });
}

// ---- boot chain ----
const TESTBYTES = num(config.testBytes, 96 * 1024);
Timer.set(() => {
  gcTest("no-wifi");
  genTest("no-wifi", TESTBYTES, () => {
    connectWiFi((up) => {
      if (up) { gcTest("wifi-up"); genTest("wifi-up", TESTBYTES, after); }
      else after();
    });
  });
}, 100);
function after() {
  if (wifiInfo.state === "up") startHttp();
  log(`ready: heap ${JSON.stringify(sampleHeap())} peak ${JSON.stringify(peak)}`);
  if (cfg.mode === "paced" || cfg.mode === "free") startStream(cfg.mode, cfg.baud, cfg.inflight);
  else log("waiting for GET /start?mode=paced|free (or mcconfig ... autostart=paced)");
}

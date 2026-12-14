#!/usr/bin/env node
// v104 host test (Node): job sinks "app" (loopback) and "both" (mirror) of POST /gcode/exchange, end to end:
// gcodeRing + uartStream (paced, like main.js) -> es6-cb/app-sink.js lineQueue / exchange() -> a fake
// device.exchange -> es6/device-client.js runLoopback -> es6/printer-sim.js PrinterSim (and its ok replies back).
// Checks the FNV-1a / line / byte counts on both ends, the inflight backpressure of a slow simulated printer,
// and, for "both", that the mirror never stalls UART2 (received + dropped = all lines, in order).
//   node host/test-loopback.js
import assert from "node:assert/strict";
import { buildDuck } from "../../es6-cb/bench-cases.js";
import { cutterCbState } from "../../es6-cb/cutter-cb.js";
import { cutterCursor, cursorReset } from "../../es6-cb/cutter-cursor.js";
import { gcodeRing } from "../../es6-cb/gcode-ring.js";
import { uartStream } from "../../es6-cb/uart-stream.js";
import { lineQueue, exchange, feedRx, sinkOf } from "../../es6-cb/app-sink.js";
import { runLoopback, makeDevice } from "../../es6/device-client.js";
import { PrinterSim, fnv1a, FNV_INIT } from "../../es6/printer-sim.js";

const DUCK = { lines: 35247, bytes: 1122556 };
const later = (fn, ms) => setTimeout(fn, ms);
const tick = () => new Promise((r) => setImmediate(r));

function board(sink, inflight, uartRate) {
  const { block, printer } = buildDuck();
  const cursor = cutterCursor(cutterCbState(block));
  cursorReset(cursor);
  const ring = gcodeRing(printer, cursor, { ring: 2048, now: Date.now });
  const q = lineQueue(2048, sink === "both");
  let uart = null, write;
  if (sink === "app") write = (pos, k) => q.write(pos, k, ring.buf);
  else {
    // a UART + printer that acks each complete line at once, taking at most uartRate bytes per ms
    uart = { bytes: 0, h: FNV_INIT, lines: [], cur: "", budget: 0, t: Date.now() };
    const port = (pos, k) => {
      const t = Date.now();
      uart.budget = Math.min(4096, uart.budget + (t - uart.t) * uartRate); uart.t = t;
      const n = Math.min(k, Math.floor(uart.budget));
      if (n <= 0) return 0;
      uart.budget -= n;
      let acks = 0;
      for (let i = 0; i < n; i++) {
        const b = ring.buf[pos + i];
        uart.h = Math.imul(uart.h ^ b, 0x01000193) >>> 0; uart.bytes++;
        if (b === 10) { uart.lines.push(uart.cur); uart.cur = ""; acks++; } else uart.cur += String.fromCharCode(b);
      }
      if (acks) setImmediate(() => { for (let i = 0; i < acks; i++) s.readable(OK, 3); });
      return n;
    };
    write = (pos, k) => {   // the same wrapper as main.js (sink "both")
      const r = port(pos, k), n = r === true ? k : r > 0 ? (r > k ? k : r | 0) : 0;
      if (n > 0) q.write(pos, n, ring.buf);
      return r;
    };
  }
  const OK = new Uint8Array([111, 107, 10]);
  let done = null, maxOut = 0;
  const s = uartStream(ring, { write, defer: (fn) => setImmediate(fn), later, now: Date.now },
    { mode: "paced", inflight, sliceMs: 5, hash: true, ackTimeoutMs: 5000, stuckMs: 60000, onDone: (st) => { done = st; } });
  const scratch = new Uint8Array(64);
  const device = {
    calls: 0,
    async exchange(req) {
      this.calls++;
      await tick();   // an HTTP round trip: the board's timers run in between
      const r = exchange(req, { sink, stream: s, queue: q, scratch });
      maxOut = Math.max(maxOut, r.stats.inflight);
      return JSON.parse(JSON.stringify(r));
    },
  };
  return { s, q, ring, device, uart, get done() { return done; }, get maxOut() { return maxOut; } };
}

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; };

// 0. lineQueue / feedRx / sinkOf units
{
  const src = new TextEncoder().encode("G1 X1\nG1 X2\nG1 X3\n");
  const q = lineQueue(12);
  ok(q.write(0, src.length, src) === 12 && q.lines === 2, "queue takes what fits (12 B, 2 lines)");
  ok(JSON.stringify(q.popLines(1)) === '["G1 X1"]' && q.bytes === 6, "pop one line");
  ok(q.write(12, 6, src) === 6 && JSON.stringify(q.popLines(9)) === '["G1 X2","G1 X3"]' && q.bytes === 0, "wraps around");
  const d = lineQueue(12, true);
  for (let i = 0; i < src.length; i += 6) d.write(i, 6, src);   // pieces, as uart-stream writes (<= 32 B)
  ok(d.dropped === 1 && JSON.stringify(d.popLines(9)) === '["G1 X2","G1 X3"]', "drop mode: the oldest whole line goes");
  let got = "";
  feedRx({ readable: (b, n) => { got += new TextDecoder().decode(b.subarray(0, n)); } }, ["ok", "ok T:200.0 /200.0"]);
  ok(got === "ok\nok T:200.0 /200.0\n", "feedRx: one line each");
  ok(sinkOf("app") === "app" && sinkOf("both") === "both" && sinkOf(undefined) === "uart" && sinkOf("x") === "uart", "sinkOf");
  const idle = exchange({}, { sink: "uart", stream: null, queue: null });
  ok(idle.ok && idle.done && idle.lines.length === 0 && idle.state === "idle", "exchange without a stream");
}

// v107b: a mirrored exchange allocates per LINE, not per character (board: XS slot / chunk heap growth -> "memory full")
{
  const long = "G1 X" + "9".repeat(200);   // > the 160 B line buffer: joined from pieces
  const src = new TextEncoder().encode("G1 X1.000 Y2.000 E3.000\r\n" + long + "\n\nG1 X5\n");
  const q = lineQueue(300, true);
  for (let i = 0; i < 40; i++) q.popLines(9);   // move rd around the ring so lines wrap
  q.write(0, src.length, src);
  let calls = 0;
  const fcc = String.fromCharCode;
  String.fromCharCode = function (...a) { calls++; return fcc.apply(String, a); };
  let got;
  try { got = q.popLines(9); } finally { String.fromCharCode = fcc; }
  ok(JSON.stringify(got) === JSON.stringify(["G1 X1.000 Y2.000 E3.000", long, "", "G1 X5"]), "popLines: CR dropped, long line joined, blank kept");
  ok(calls <= got.length + 1, "popLines: one fromCharCode per line, not per char (" + calls + " calls, " + got.length + " lines; v107: " + src.length + ")");
  // exchange() while the stream runs must not build stream.stats() (26 fields + strings) on every poll
  const { block, printer } = buildDuck();
  const cur = cutterCursor(cutterCbState(block));
  cursorReset(cur);
  const ring = gcodeRing(printer, cur, { ring: 2048, now: Date.now });
  const q2 = lineQueue(2048, true);
  const st = uartStream(ring, { write: (pos, k) => { q2.write(pos, k, ring.buf); return k; }, defer: (fn) => setImmediate(fn), later, now: Date.now },
    { mode: "paced", inflight: 4, sliceMs: 5, hash: true, onDone() {} });
  st.start();
  await tick();
  let statsCalls = 0;
  const real = st.stats;
  st.stats = () => { statsCalls++; return real(); };
  const r = exchange({ maxLines: 64 }, { sink: "both", stream: st, queue: q2 });
  st.stats = real;
  ok(st.state === "running" && statsCalls === 0, "exchange while running: no stream.stats() call (" + statsCalls + ")");
  ok(r.state === "running" && r.done === false && r.stats.lines === st.linesSent && r.stats.bytes === st.bytes && r.stats.inflight === st.linesSent - st.acks, "exchange counters = stream counters");
  st.stop();
  const r2 = exchange({}, { sink: "both", stream: st, queue: q2 });
  ok(r2.state === "stopped" && typeof r2.stats.fnv === "string", "final exchange carries the fnv (" + r2.stats.fnv + ")");
}

// 1. sink "app": a slow printer (buffer 4, 1x) holds the stream at inflight 16; then fast, to the end
{
  const b = board("app", 16);
  const sim = new PrinterSim({ bufferSize: 4, instantTemp: true });
  let sp = 1;
  const states = [];
  const lb = runLoopback({ device: b.device, sim, sink: "app", speed: () => sp, intervalMs: 1, onState: (st, r) => states.push([st.bufferUsed, r.stats.inflight, r.stats.lines]) });
  b.s.start();
  await new Promise((r) => setTimeout(r, 400));
  const st = b.s.stats();
  const sim1 = sim.getState();
  ok(st.lines - st.acks <= 16, "inflight <= 16 (" + (st.lines - st.acks) + ")");
  ok(st.lines < 400, "a 1x printer holds the stream back: " + st.lines + " lines in 400 ms");
  ok(sim1.bufferUsed === 4 || sim1.blocked, "the sim buffer is full or waiting (" + sim1.bufferUsed + ", " + sim1.blocked + ")");
  ok(b.maxOut === 16, "the window filled to 16 lines (max " + b.maxOut + ")");
  const before = b.s.stats().lines;
  await new Promise((r) => setTimeout(r, 150));
  ok(b.s.stats().lines - before < 120, "still paced by the sim: +" + (b.s.stats().lines - before) + " lines in 150 ms");
  sp = 0; // as fast as possible
  const info = await lb.done;
  const end = b.done, ss = sim.getState();
  ok(info.done && end && end.state === "done", "stream done: " + (end && end.state));
  ok(end.lines === DUCK.lines && end.bytes === DUCK.bytes, "board: " + end.lines + " lines, " + end.bytes + " B");
  ok(ss.linesReceived === DUCK.lines && ss.bytes === DUCK.bytes, "sim: " + ss.linesReceived + " lines, " + ss.bytes + " B");
  ok(ss.fnv1a32 === end.fnv, "FNV-1a board " + end.fnv + " = sim " + ss.fnv1a32);
  ok(end.acks === DUCK.lines && end.missingAcks === 0, "every line acked by the sim (" + end.acks + ")");
  ok(ss.idle && ss.pos.z === 15, "sim idle at Z=15 (" + ss.pos.z + ")");
  console.log("ok   sink app: " + end.lines + " lines " + end.bytes + " B fnv " + end.fnv + " in " + info.rounds + " exchanges, " + (end.elapsedMs / 1000).toFixed(1) + " s");
  globalThis.FNV = end.fnv;
}

// 2. sink "both", fast polling: UART2 runs on its own acks; the mirror sees every line (or counts what it dropped)
for (const [label, interval, rate] of [["fast poll", 1, 60], ["slow poll", 60, 300]]) {
  const b = board("both", 4, rate);
  const sim = new PrinterSim({ bufferSize: 16, instantTemp: true, rxLimit: 1e6 });
  const got = [];
  const prevFeed = sim.feedLine.bind(sim);
  sim.feedLine = (l) => { got.push(l); return prevFeed(l); };
  const lb = runLoopback({ device: b.device, sim, sink: "both", speed: () => 0, intervalMs: interval, maxLines: 64 });
  b.s.start();
  const info = await lb.done;
  const end = b.done, u = b.uart;
  ok(end && end.state === "done" && end.lines === DUCK.lines && end.bytes === DUCK.bytes, label + ": UART2 got everything (" + end.lines + ")");
  ok((u.h >>> 0).toString(16).padStart(8, "0") === end.fnv && end.fnv === globalThis.FNV, label + ": UART fnv " + end.fnv);
  const dropped = info.last.dropped || 0;
  ok(got.length + dropped === DUCK.lines, label + ": mirror received " + got.length + " + dropped " + dropped + " = " + DUCK.lines);
  let j = 0;
  for (const l of got) { while (j < u.lines.length && u.lines[j] !== l) j++; j++; }
  ok(j <= u.lines.length, label + ": mirrored lines are in UART order");
  if (!dropped) ok(sim.getState().fnv1a32 === end.fnv, label + ": no drops, mirror fnv = " + sim.getState().fnv1a32);
  if (label === "slow poll") ok(dropped > 0, "slow poll drops old lines instead of stalling UART2 (" + dropped + ")");
  console.log("ok   sink both (" + label + "): UART " + end.lines + " lines in " + (end.elapsedMs / 1000).toFixed(1) + " s; mirror " + got.length + " lines, dropped " + dropped + ", " + info.rounds + " exchanges");
}

// v105: a failed /gcode/exchange keeps the ok replies; the retry sends them (v104 lost them: board "stuck" after 60 s)
{
  const sim = new PrinterSim({ bufferSize: 4, instantTemp: true });
  const calls = [];
  let n = 0;
  const device = {
    async exchange(req) {
      calls.push(req.rx.slice());
      n++;
      if (n === 1) return { ok: true, lines: ["G1 X1 F600", "G1 X2", "G1 X3"], done: false, stats: {} };
      if (n === 2) throw new Error("network hiccup");
      return { ok: true, lines: [], done: true, stats: {} };
    },
  };
  const lb = runLoopback({ device, sim, sink: "app", speed: () => 0, intervalMs: 1, sleep: () => Promise.resolve() });
  const info = await lb.done;
  ok(info.done, "retry: the loopback finishes after one failed exchange");
  ok(calls[1].length === 3 && calls[1].every((t) => t === "ok"), "retry: the failed request carried the 3 oks");
  ok(calls[2].length === 3 && calls[2].every((t) => t === "ok"), "retry: the next request sends the same 3 oks again (" + JSON.stringify(calls[2]) + ")");
  ok(calls.length === 3, "retry: nothing sent twice after success");
}

// v107c: the loopback never stops silently (v107: an unreadable reply threw inside the async loop, the rejected promise had no
// observer, onEnd never ran and the board waited for acks until "stuck"; a request that never settled hung it the same way)
{
  const mkSim = () => new PrinterSim({ bufferSize: 4, instantTemp: true });
  const fast = { speed: () => 0, intervalMs: 1, sleep: () => new Promise((r) => setTimeout(r, 2)), stallMs: 0 };
  // a) unreadable replies (null / not an object): retried, logged, then the loop ends with an error and onEnd runs
  {
    const retries = [], ends = [];
    const lb = runLoopback({ ...fast, device: { exchange: async () => null }, sim: mkSim(), sink: "app", onRetry: (e, k) => retries.push(k), onEnd: (i) => ends.push(i) });
    const info = await lb.done;
    ok(info.error && /unreadable/.test(info.error.message) && retries.join() === "1,2,3,4" && ends.length === 1, "null reply: 4 retries logged, then error + onEnd (" + (info.error && info.error.message) + ")");
  }
  // b) an exception inside the loop (the sim throws) ends it with onEnd instead of an unhandled rejection
  {
    const sim = mkSim();
    sim.feedLine = () => { throw new Error("boom"); };
    const ends = [];
    const lb = runLoopback({ ...fast, device: { exchange: async () => ({ ok: true, lines: ["G1 X1"], done: false, stats: {} }) }, sim, sink: "app", onEnd: (i) => ends.push(i) });
    const info = await lb.done;
    ok(info.error && info.error.message === "boom" && ends.length === 1, "exception in the loop: done resolves with the error, onEnd ran");
  }
  // c) a request that never settles (iOS fetch): exchange timeout -> retry, and the watchdog reports it
  {
    let calls = 0;
    const stalls = [], retries = [];
    const device = { exchange: () => { calls++; return calls === 1 ? new Promise(() => {}) : Promise.resolve({ ok: true, lines: [], done: true, stats: {} }); } };
    const lb = runLoopback({ ...fast, device, sim: mkSim(), sink: "app", stallMs: 60, exchangeTimeoutMs: 150, onStall: (s, why) => stalls.push(why), onRetry: (e) => retries.push(e.message) });
    const info = await lb.done;
    ok(info.done && calls === 2 && /no reply from the board/.test(retries[0]), "hung request: timed out after 0.15 s, retried, finished (" + retries[0] + ")");
    ok(stalls.length >= 1 && /waiting .* for the board's reply/.test(stalls[0]), "watchdog logged the stall: " + stalls[0]);
  }
  // d) a healthy run never calls onStall
  {
    const stalls = [];
    let n = 0;
    const device = { exchange: async () => (++n < 30 ? { ok: true, lines: ["G1 X" + n], done: false, stats: {} } : { ok: true, lines: [], done: true, stats: {} }) };
    const lb = runLoopback({ ...fast, device, sim: mkSim(), sink: "app", stallMs: 200, onStall: (s, why) => stalls.push(why) });
    const info = await lb.done;
    ok(info.done && stalls.length === 0, "healthy loop: no stall report");
  }
  // e) makeDevice: the timeout covers the body, and a non-JSON reply is an error (v107 returned null and the loop crashed on r.lines)
  {
    const slowBody = (url, o) => Promise.resolve({ ok: true, status: 200, headers: new Map([["content-type", "application/json"]]),
      json: () => new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))) });
    const dev = makeDevice({ fetch: slowBody, base: "10.0.0.39", timeoutMs: 80 });
    let err = null;
    try { await dev.exchange({}); } catch (e) { err = e; }
    ok(err && err.unreachable, "exchange with a stalled body fails after the timeout (" + (err && err.message) + ")");
    const garbled = () => Promise.resolve({ ok: true, status: 200, headers: new Map([["content-type", "application/json"]]), json: async () => { throw new SyntaxError("bad json"); } });
    err = null;
    try { await makeDevice({ fetch: garbled, base: "10.0.0.39" }).exchange({}); } catch (e) { err = e; }
    ok(err && /unreadable reply/.test(err.message), "a 200 reply that is not JSON throws (" + (err && err.message) + ")");
  }
}
console.log("all " + pass + " loopback checks passed");
process.exit(0);

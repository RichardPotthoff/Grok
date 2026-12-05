#!/usr/bin/env node
// Host unit test (Node) of diag-tests.js with a simulated UART (128-byte TX FIFO draining at baud/10 B/s on a
// virtual clock), a simulated Digital and virtual timers. Each scenario is a fault the real hardware could have;
// the verdict text must name it.
//   node host/test-diag.js
import assert from "node:assert/strict";
import { makeDiag, decodeRegs, regsLine, verdictLoopback, verdictFifo, intNames } from "../diag-tests.js";

// ---- virtual clock + timers ----
function makeClock() {
  let t = 0, id = 0;
  const timers = new Map();
  return {
    now: () => t,
    Timer: {
      set(fn, ms) { const h = ++id; timers.set(h, { at: t + ms, fn, every: 0 }); return h; },
      repeat(fn, ms) { const h = ++id; timers.set(h, { at: t + ms, fn, every: ms }); return h; },
      clear(h) { timers.delete(h); },
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let best = null, bh = 0;
        for (const [h, x] of timers) if (x.at <= end && (!best || x.at < best.at)) { best = x; bh = h; }
        if (!best) break;
        t = best.at;
        if (best.every) best.at += best.every; else timers.delete(bh);
        best.fn();
      }
      t = end;
    },
    pending: () => timers.size,
  };
}

// ---- simulated UART ----
function makeUart(clock, f) {   // f: {dead, padBroken, jumper, noRx}
  const u = { fifo: 0, lastT: 0, rx: [], loopbit: 0, txd: 0, padEdgesAlways: 0 };
  const drain = (baud) => {
    const dt = clock.now() - u.lastT;
    u.lastT = clock.now();
    if (f.dead) return;
    const n = Math.min(u.fifo, Math.floor(dt * baud / 10000));
    if (n > 0) {
      u.fifo -= n;
      u.lastT = clock.now() - ((dt * baud / 10000) - n) * 10000 / baud;
      if (!f.noRx && (u.loopbit || (f.jumper && !f.padBroken))) for (let i = 0; i < n; i++) u.rx.push(u.sent.shift());
      else u.sent.splice(0, n);
    }
  };
  u.sent = [];
  u.drain = drain;
  return u;
}

function makeEnv(f = {}) {
  const clock = makeClock();
  const uart = makeUart(clock, f);
  const log = [];
  const digitals = [];
  class Digital {
    constructor(o) { Object.assign(this, { opts: o, level: 0, writes: 0, closed: false }); digitals.push(this); this.opts.onReadable && (this.cb = o.onReadable); }
    write(v) { this.level = v; this.writes++; }
    read() { return this.level; }
    close() { this.closed = true; }
  }
  Digital.Output = 1; Digital.Input = 2; Digital.InputPullUp = 3; Digital.Rising = 1; Digital.Falling = 2;
  let port = null, opened = 0, closedCount = 0;
  const UartDiag = {
    native: true,
    regs(p, tx, rx, out) { out.fill(0); out[0] = (uart.fifo << 16) | (uart.rx.length); out[3] = 2; out[6] = 694; out[7] = (1 << 23) | (1 << 24); out[10] = 4 << 12; out[11] = 4 << 12 | 1 << 9; out[19] = 0x55415254; return true; },
    edges(p, tx, usec, out) {
      const act = uart.fifo > 0 && !f.dead;
      out[0] = act ? 400 : 0; out[1] = act && !f.padBroken ? 400 : 0;
      out[2] = act && (uart.loopbit || (f.jumper && !f.padBroken)) && !f.noRx ? 400 : 0; out[3] = 5000;
    },
  };
  const env = {
    Timer: clock.Timer, now: clock.now, log: (s) => log.push(s), Digital, UartDiag,
    defaults: { baud: 115200, port: 2, tx: 17, rx: 16, driver: "moddable", route: "iomux" },
    busy: () => null,
    openPort(o) {
      if (port) env.closePort();
      opened++;
      uart.fifo = 0; uart.rx = []; uart.sent = []; uart.lastT = clock.now(); uart.loopbit = 0;
      const diagc = { rxCallback: 0, rxPolled: 0, onWritable: 0 };
      port = {
        baud: o.baud, portNo: o.port, tx: o.transmit, rx: o.receive, driver: o.driver, route: o.route, diag: diagc, onRaw: null,
        loop(on) { uart.loopbit = on ? 1 : 0; },
        txCount() { uart.drain(o.baud); return uart.fifo; },
        rxCount() { uart.drain(o.baud); return uart.rx.length; },
        poll() {
          uart.drain(o.baud);
          const n = uart.rx.length;
          if (n && this.onRaw) { this.onRaw(Uint8Array.from(uart.rx), n); diagc.rxPolled += n; }
          uart.rx = [];
          return n;
        },
        writeRaw(data) {
          uart.drain(o.baud);
          if (data.length > 128 - uart.fifo) return false;
          uart.fifo += data.length;
          for (const b of data) uart.sent.push(b);
          return true;
        },
        regs(out) { return UartDiag.regs(o.port, o.transmit, o.receive, out); },
        close() {},
      };
      return port;
    },
    closePort() { closedCount++; port = null; },
  };
  return { clock, env, log, digitals, uart, state: () => ({ port, opened, closedCount }) };
}

function run(f, call, q = {}, ms = 5000) {
  const e = makeEnv(f);
  const d = makeDiag(e.env);
  const r = d[call](q);
  e.clock.advance(ms);
  return { e, d, r, last: d.status().last };
}

function testSquare() {
  const e = makeEnv();
  const d = makeDiag(e.env);
  const r = d.square({ pin: "17", hz: "2" });
  assert.equal(r.ok, true);
  assert.equal(e.state().closedCount, 1);        // port closed before the pin is taken
  e.clock.advance(1000);
  const dg = e.digitals[0];
  assert.ok(dg.writes >= 3 && dg.writes <= 6, "writes " + dg.writes);   // 250 ms half period: ~4 toggles per second
  assert.equal(dg.opts.pin, 17);
  d.stop();
  assert.equal(dg.closed, true);
  assert.equal(dg.level, 1);                      // idles high
  assert.equal(d.active, "");
  const b = d.square({ pin: "17", burst: "1" });
  assert.equal(b.ok, true);
  e.clock.advance(1000);
  assert.ok(e.digitals[1].writes >= 8000, "burst writes " + e.digitals[1].writes);
  assert.ok(e.log.some((l) => l.indexOf("burst of 2000") >= 0));
  // an error from Digital is reported, not thrown
  e.env.Digital = null;
  assert.ok(makeDiag(e.env).square({}).error.indexOf("not in this build") >= 0);
  console.log("ok square");
}

function testPinread() {
  const e = makeEnv();
  const d = makeDiag(e.env);
  assert.equal(d.pinread({ pin: "16" }).ok, true);
  const dg = e.digitals[0];
  assert.equal(dg.opts.mode, 3);                  // pull-up
  dg.level = 0; dg.cb.call(dg); dg.level = 1; dg.cb.call(dg);
  assert.equal(d.status().active.edges, 2);
  assert.ok(e.log.some((l) => l.indexOf("pin 16 -> 0") >= 0));
  d.stop();
  console.log("ok pinread");
}

function testLoopbackGood() {
  for (const q of [{ internal: "1" }, {}]) {
    const x = run({ jumper: true }, "loopback", q);
    assert.equal(x.last.kind, "loopback");
    assert.equal(x.last.result.wrote, 64);
    assert.equal(x.last.result.read, 64);
    assert.equal(x.last.result.match, true);
    assert.ok(/OK/.test(x.last.result.verdict), x.last.result.verdict);
    assert.equal(x.e.state().port, null, "port released");
  }
  console.log("ok loopback good (internal and jumper)");
}
function testLoopbackFaults() {
  let x = run({ jumper: true, dead: true }, "loopback", {});
  assert.equal(x.last.result.read, 0);
  assert.ok(/never toggled|not sending/.test(x.last.result.verdict), x.last.result.verdict);
  x = run({ jumper: true, padBroken: true }, "loopback", {});
  assert.equal(x.last.result.read, 0);
  assert.ok(/pin routing/.test(x.last.result.verdict), x.last.result.verdict);
  x = run({ jumper: false }, "loopback", {});     // no jumper: pad toggles, RXD does not
  assert.ok(/jumper/.test(x.last.result.verdict), x.last.result.verdict);
  x = run({ jumper: false }, "loopback", { internal: "1" });   // internal loopback OK though no jumper
  assert.equal(x.last.result.match, true);
  x = run({ jumper: false, noRx: true }, "loopback", { internal: "1" });
  assert.ok(/internal loopback received nothing/.test(x.last.result.verdict), x.last.result.verdict);
  console.log("ok loopback faults named");
}
function testFifoProbe() {
  let x = run({}, "fifoprobe", { baud: "9600" }, 4000);
  const r = x.last.result;
  assert.equal(r.accepted, 128);
  assert.ok(r.drainedAtMs >= 100 && r.drainedAtMs <= 200, "drain " + r.drainedAtMs);   // 128 B at 9600 = 133 ms
  assert.equal(r.roomReturned, true);
  assert.ok(/transmitter runs at the right baud/.test(r.verdict), r.verdict);
  x = run({ dead: true }, "fifoprobe", { baud: "9600" }, 6000);
  assert.equal(x.last.result.accepted, 128);
  assert.equal(x.last.result.drainedAtMs, -1);
  assert.ok(/never drained/.test(x.last.result.verdict), x.last.result.verdict);
  console.log("ok fifoprobe");
}
function testRegs() {
  const e = makeEnv();
  const d = makeDiag(e.env);
  const r = d.regs({ port: "2" });
  assert.equal(r.ok, true);
  assert.equal(r.regs.clockEnabled, true);
  assert.equal(r.regs.txPad.ioMuxFunc, 4);
  assert.equal(r.regs.rxPad.inputEnable, 1);
  assert.equal(r.regs.baudEstimate, Math.round(80000000 / 694));
  assert.ok(/uart2 regs: .*intEna=\[TXFIFO_EMPTY\]/.test(regsLine(r.regs)));
  assert.equal(intNames(0), "-");
  assert.equal(intNames(0x4003), "RXFIFO_FULL|TXFIFO_EMPTY|TX_DONE");
  console.log("ok regs decode");
}
function testBusyAndStop() {
  const e = makeEnv();
  e.env.busy = () => "stream running; /stop first";
  const d = makeDiag(e.env);
  assert.ok(d.loopback({}).error);
  assert.ok(d.square({}).error);
  assert.equal(e.state().opened, 0);
  const e2 = makeEnv();
  const d2 = makeDiag(e2.env);
  d2.fifoprobe({});
  assert.equal(d2.active, "fifoprobe");
  d2.loopback({});                                 // replaces the running probe
  assert.equal(d2.active, "loopback");
  d2.stop();
  assert.equal(e2.clock.pending(), 0, "all timers cleared");
  console.log("ok busy / stop");
}
function testVerdicts() {
  assert.ok(/refused/.test(verdictLoopback({ wrote: 0, n: 64, got: 0, match: false, internal: false, edges: null, dg: {} })));
  assert.ok(/cannot tell/.test(verdictLoopback({ wrote: 64, n: 64, got: 0, match: false, internal: false, edges: null, dg: {} })));
  assert.ok(/differs/.test(verdictLoopback({ wrote: 64, n: 64, got: 5, match: false, internal: false, edges: null, dg: {} })));
  assert.ok(/inferred/.test(verdictFifo({ accepted: 128, native: false, roomReturned: true })));
  console.log("ok verdicts");
}

testSquare(); testPinread(); testLoopbackGood(); testLoopbackFaults(); testFifoProbe(); testRegs(); testBusyAndStop(); testVerdicts();
console.log("all diag tests passed");

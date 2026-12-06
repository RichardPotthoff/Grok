#!/usr/bin/env node
// Host unit test (Node) of diag-tests.js with a simulated UART (128-byte TX FIFO draining at baud/10 B/s on a
// virtual clock), a simulated Digital and virtual timers. Each scenario is a fault the real hardware could have;
// the verdict text must name it.
//   node host/test-diag.js
import assert from "node:assert/strict";
import { makeDiag, decodeRegs, regsLine, hwSummary, verdictLoopback, verdictFifo, intNames, decodeSnap, snapLines, decodeBuild, verdictUartRegs, makeRxChecker, verdictRx } from "../diag-tests.js";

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
  uart.other = 0; uart.otherAt = 0; uart.alias = false;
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
  const words = (out) => new Uint32Array(out.buffer, out.byteOffset, out.byteLength >> 2);
  const clockBits = f.clockOff ? 0 : (1 << 23) | (1 << 24);
  const state = { clk: clockBits, rst: f.reset ? 1 << 23 : 0 };
  const UartDiag = {
    native: true,
    calls: { regs: 0, clock: 0, poke: 0, txoe: 0 },
    regs(p, tx, rx, out) {
      assert.ok(out instanceof Uint8Array, "regs output must be a Uint8Array (xsmc rejects Uint32Array)");
      assert.ok(out.byteLength >= 80);
      UartDiag.calls.regs++;
      if (f.regsThrow) throw new TypeError("invalid buffer");
      const o = words(out);
      o.fill(0);
      o[0] = ((f.zeroFifo ? 0 : uart.fifo) << 16) | (uart.rx.length); o[3] = 2; o[4] = 1 << 27; o[6] = f.badBaud ? 1 : 694; o[7] = state.clk; o[8] = state.rst;
      o[9] = f.oenSel ? 0x500 : 0x100; o[10] = 4 << 12; o[11] = 4 << 12 | 1 << 9; o[15] = f.oenSel ? 0 : (1 << 17); o[19] = 0x55415254; return true;
    },
    edges(p, tx, usec, out) {
      assert.ok(out instanceof Uint8Array && out.byteLength >= 16);
      if (f.edgesThrow) throw new TypeError("invalid buffer");
      const o = words(out);
      const act = uart.fifo > 0 && !f.dead;
      o[0] = act ? 400 : 0; o[1] = act && !f.padBroken ? 400 : 0;
      o[2] = act && (uart.loopbit || (f.jumper && !f.padBroken)) && !f.noRx ? 400 : 0; o[3] = 5000;
    },
    clock(p, pulse, out) {
      assert.ok(out instanceof Uint8Array && out.byteLength >= 24);
      UartDiag.calls.clock++;
      const o = words(out);
      o[0] = state.clk; o[1] = state.rst; o[2] = 0;
      state.clk |= (1 << 23) | (1 << 24); state.rst = 0;
      o[3] = state.clk; o[4] = state.rst; o[5] = 0;
    },
    poke(p, mode, count, usec, out) {
      assert.ok(out instanceof Uint8Array && out.byteLength >= 24);
      UartDiag.calls.poke++;
      const o = words(out);
      const lands = f.pokeLands ? true : (f.pokeApbOnly ? mode === 1 : !f.zeroFifo);
      o[0] = lands ? count : 0; o[1] = lands ? count : 0; o[2] = (f.instant || f.pokeLands) ? 30 : (lands ? 8 : 0); o[3] = 0; o[4] = 9000; o[5] = 0;
    },
    snap(tx, rx, out) {                // v84: 36 words; UART2 = the simulated uart, UART1 = bytes that landed there by the alias bug
      assert.ok(out instanceof Uint8Array && out.byteLength >= 144);
      if (f.snapThrow) throw new TypeError("invalid buffer");
      uart.drain(port ? port.baud : 115200);
      const baud = port ? port.baud : 115200;
      const dt = clock.now() - uart.otherAt;
      uart.other = Math.max(0, uart.other - Math.floor(dt * baud / 10000));
      uart.otherAt = clock.now();
      const o = words(out);
      o.fill(0);
      for (let n = 0; n < 3; n++) { o[8 * n + 3] = 1 << 27; o[8 * n + 5] = 694; }
      o[2 * 8 + 0] = (Math.min(uart.fifo, 128) << 16);
      o[1 * 8 + 0] = (Math.min(uart.other, 128) << 16);
      o[24] = (1 << 2) | (1 << 5) | (1 << 23) | (1 << 24); o[25] = 0;
      o[26] = 0x100; o[27] = 4 << 12; o[29] = 4 << 12; o[31] = 1 << 17; o[34] = 0x60020000; o[35] = 0x534e4150;
    },
    build() { return (f.stockOk ? 1 : 0) | (3 << 8) | (3 << 16); },
    txCount(p) {
      if (f.zeroFifo) return 0;
      uart.drain(port ? port.baud : 115200);
      return (port && p === port.portNo) ? uart.fifo : 0;
    },
    rxCount() { return uart.rx.length; },
    txoe(p, tx, out) {
      assert.ok(out instanceof Uint8Array && out.byteLength >= 16);
      UartDiag.calls.txoe++;
      const o = words(out);
      o[0] = f.oenSel ? 0x500 : 0x100; o[1] = f.oenSel ? 0 : (1 << 17);
      o[2] = 0x100; o[3] = (1 << 17);
    },
  };
  const env = {
    Timer: clock.Timer, now: clock.now, log: (s) => log.push(s), Digital, UartDiag,
    defaults: { baud: 115200, port: 2, tx: 17, rx: 16, driver: "idf", route: "iomux" },
    busy: () => null,
    openPort(o) {
      if (port) env.closePort();
      if (o.uartclk > 0) UartDiag.clock(o.port, 0, new Uint8Array(24));
      if (f.openFail === o.driver) throw new Error("uart_driver_install failed: esp_err 258");
      uart.alias = !!f.alias && o.driver === "moddable";
      const txoeOn = (o.txoe === undefined || o.txoe === null) ? 1 : (o.txoe | 0);
      if (txoeOn) UartDiag.txoe(o.port, o.transmit, new Uint8Array(16));
      opened++;
      env.lastOpen = o;
      uart.fifo = 0; uart.rx = []; uart.sent = []; uart.lastT = clock.now(); uart.loopbit = 0;
      const diagc = { rxCallback: 0, rxPolled: 0, onWritable: 0, rxLimitHits: 0, rxFix: o.driver === "moddablefix" ? (o.rxfix === undefined ? 1 : o.rxfix) : -1 };
      port = {
        baud: o.baud, portNo: o.port, tx: o.transmit, rx: o.receive, driver: o.driver, route: o.route, diag: diagc, onRaw: null,
        loop(on) { uart.loopbit = on ? 1 : 0; },
        txCount() { uart.drain(o.baud); return f.zeroFifo ? 0 : uart.fifo; },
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
          if (!f.zeroFifo && data.length > 128 - uart.fifo) return false;
          if (f.zeroFifo) return true;                 // v78 hardware: everything accepted, nothing in the FIFO
          if (uart.alias) { uart.other += data.length; uart.otherAt = clock.now(); return true; }   // stock serial.c on IDF 6.1: UART1's FIFO
          uart.fifo += data.length;
          for (const b of data) uart.sent.push(b);
          return true;
        },
        regs(out) { return UartDiag.regs(o.port, o.transmit, o.receive, out); },
        rxReset() { env.rxResets = (env.rxResets || 0) + 1; },
        rxSummary() { return { total: 0, reads: 0, zero: 0, stale: f.stale || 0, ghostReads: f.ghost ? 2 : 0, ghostBytes: f.ghost || 0, maxRead: 0, head: "", headAscii: "" }; },
        rxLines() { return ["rx capture [sim]: 0 B"]; },
        diag: diagc,
        close() {},
      };
      return port;
    },
    closePort() { closedCount++; port = null; },
  };
  return { clock, env, log, digitals, uart, UartDiag, state: () => ({ port, opened, closedCount }) };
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
    assert.equal(x.e.env.lastOpen.driver, "idf", "default driver is idf when the URL has no driver=");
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
  assert.equal(r.regs.hex.clkEn, "0x" + ((1 << 23) | (1 << 24)).toString(16));
  assert.equal(r.regs.txPad.ioMuxFunc, 4);
  assert.equal(r.regs.rxPad.inputEnable, 1);
  assert.equal(r.regs.baudEstimate, Math.round(80000000 / 694));
  assert.equal(hwSummary(r.regs).clockEnabled, true);
  assert.equal(r.regs.txPad.oenSel, 0);
  assert.equal(r.regs.txPad.oenInv, 0);
  assert.equal(r.regs.txPad.gpioEnBit, 1);
  assert.ok(/clkEn=0x1800000/.test(regsLine(r.regs)), regsLine(r.regs));
  assert.ok(/oenSel=0 oenInv=0 gpioEn17=1/.test(regsLine(r.regs)), regsLine(r.regs));
  assert.ok(/gpioEn=0x20000/.test(regsLine(r.regs)), regsLine(r.regs));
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


// ---- v79: what the v78 hardware run exposed ----
function testV78HardwareCases() {
  // accepted everything, FIFO counter 0, UART2 clock bit off
  let x = run({ zeroFifo: true, clockOff: true }, "fifoprobe", { baud: "9600" }, 4000);
  let r = x.last.result;
  assert.equal(r.accepted, 320);
  assert.equal(r.refused, false);
  assert.equal(r.txFifoFirstChunk, 0);
  assert.ok(r.poke && r.poke.ahb && r.poke.apb, "poke ran");
  assert.equal(r.hwBefore.clockEnabled, false);
  assert.ok(/bus clock bit is OFF/.test(r.verdict), r.verdict);
  assert.ok(/uartclk/.test(r.verdict));
  // clock fine, writes land only by the APB address
  x = run({ zeroFifo: true, pokeApbOnly: true }, "fifoprobe", { baud: "9600" }, 4000);
  assert.ok(/APB FIFO address land/.test(x.last.result.verdict), x.last.result.verdict);
  // transmitted at once (baud divider wrong)
  x = run({ zeroFifo: true, instant: true, badBaud: true }, "fifoprobe", { baud: "9600" }, 4000);
  assert.ok(/baud divider is wrong \(baud~80000000/.test(x.last.result.verdict), x.last.result.verdict);
  // nothing lands anywhere, bits fine
  x = run({ zeroFifo: true }, "fifoprobe", { baud: "9600" }, 4000);
  assert.ok(/land nowhere/.test(x.last.result.verdict), x.last.result.verdict);
  console.log("ok v78 hardware case: fifoprobe verdicts");
}
function testNothingThrows() {
  // native call throws (v78: Uint32Array -> "invalid buffer"): handler returns {error}, port closed, no activity
  let e = makeEnv({ edgesThrow: true, jumper: true });
  let d = makeDiag(e.env);
  let r = d.loopback({ internal: "1" });
  assert.ok(r.error && /invalid buffer/.test(r.error), JSON.stringify(r));
  assert.equal(d.active, "");
  assert.equal(e.clock.pending(), 0);
  assert.ok(e.state().closedCount >= 1);
  // regs throw inside fifoprobe (the exact v78 crash site)
  e = makeEnv({ regsThrow: true });
  d = makeDiag(e.env);
  r = d.fifoprobe({ baud: "9600" });
  assert.ok(r.error && /invalid buffer/.test(r.error), JSON.stringify(r));
  assert.equal(d.active, "");
  // a timer body throws: the activity ends with an error result, nothing escapes
  e = makeEnv({ jumper: true });
  d = makeDiag(e.env);
  d.loopback({});
  e.state().port.poll = () => { throw new Error("boom"); };
  e.clock.advance(2000);
  assert.equal(d.active, "");
  assert.equal(d.status().last.result.error, "boom");
  assert.equal(e.state().port, null, "port closed after a failed timer");
  assert.equal(e.clock.pending(), 0);
  // Digital that throws on write while toggling
  e = makeEnv();
  d = makeDiag(e.env);
  d.square({ pin: "17" });
  e.digitals[0].write = () => { throw new Error("pin gone"); };
  e.clock.advance(1000);
  assert.equal(d.active, "");
  console.log("ok nothing throws into XS");
}
function testBoundedReceive() {
  const e = makeEnv({ jumper: true });
  const d = makeDiag(e.env);
  d.loopback({ internal: "1" });
  const p = e.state().port;
  const big = new Uint8Array(64).fill(7);
  p.poll = function () { for (let i = 0; i < 400; i++) this.onRaw(big, 64); return 25600; };   // an RX FIFO that never empties
  e.clock.advance(2000);
  const res = d.status().last.result;
  assert.equal(res.match, false);
  assert.ok(res.overflow > 0, "overflow counted instead of growing");
  assert.ok(res.read <= 256, "stored bytes bounded: " + res.read);
  console.log("ok bounded receive buffer");
}
function testUartClk() {
  let e = makeEnv({ clockOff: true });
  let d = makeDiag(e.env);
  const r = d.uartclk({ port: "2", pulse: "1" });
  assert.equal(r.ok, true);
  assert.equal(r.before.clockEnabled, false);
  assert.equal(r.after.clockEnabled, true);
  assert.equal(r.clock.rstEnAfter, "0x0");
  assert.equal(e.UartDiag.calls.clock, 1);
  // option on a test: uartclk=1 reaches openPort
  e = makeEnv({ jumper: true });
  d = makeDiag(e.env);
  d.loopback({ internal: "1", uartclk: "1" });
  assert.equal(e.UartDiag.calls.clock, 1);
  e.clock.advance(2000);
  assert.equal(d.status().last.uartclk, 1);
  // stub (no native): clear message
  e = makeEnv(); e.env.UartDiag = { native: false };
  assert.ok(makeDiag(e.env).uartclk({}).error);
  console.log("ok uartclk");
}


function testV79HardwareFifoAnomaly() {
  // v79 on hardware: poke AHB/APB both work, but JS writes never increment the UART2 counter;
  // writeMs used to include the 2x20 ms poke waits; drainedAt was 10 ms because the FIFO was always empty.
  const x = run({ zeroFifo: true, pokeLands: true, oenSel: true }, "fifoprobe", { baud: "9600" }, 4000);
  const r = x.last.result;
  assert.equal(r.txFifoFirstChunk, 0);
  assert.equal(r.accepted, 320);
  assert.equal(r.drainedAtMs, -1, "must not report a drain time when the FIFO never filled");
  assert.ok(r.poke && r.poke.ahb.afterWrite > 0 && r.poke.apb.afterWrite > 0);
  assert.ok(/direct FIFO poke works/.test(r.verdict), r.verdict);
  assert.ok(/did not land/.test(r.verdict), r.verdict);
  assert.ok(/pad driver is off/.test(r.verdict), r.verdict);
  assert.equal(r.hwBefore.oenSel, 1);
  assert.equal(r.hwBefore.gpioEnBit, 0);
  console.log("ok v79 hardware fifo anomaly verdict");
}

function testTxOe() {
  // default: txoe is on and UartDiag.txoe is called at open
  let e = makeEnv({ jumper: true });
  let d = makeDiag(e.env);
  d.loopback({ internal: "1" });
  assert.equal(e.UartDiag.calls.txoe, 1);
  e.clock.advance(2000);
  // opt-out
  e = makeEnv({ jumper: true });
  d = makeDiag(e.env);
  d.loopback({ internal: "1", txoe: "0" });
  assert.equal(e.UartDiag.calls.txoe, 0);
  e.clock.advance(2000);
  assert.equal(d.status().last.txoe, 0);
  // decode of the v79 pin state
  const a = new Uint32Array(20);
  a[9] = 0x500; a[10] = 4 << 12; a[15] = 0; a[19] = 0x55415254;
  const dec = decodeRegs(a, 2);
  assert.equal(dec.txPad.outSignal, 256);
  assert.equal(dec.txPad.oenSel, 1);
  assert.equal(dec.txPad.oenInv, 0);
  assert.equal(dec.txPad.gpioEnBit, 0);
  assert.ok(/oenSel=1 oenInv=0 gpioEn17=0/.test(regsLine(dec)), regsLine(dec));
  console.log("ok txoe default-on and opt-out");
}

function testUartRegs() {
  // 1. the v84 hypothesis: stock Moddable writes UART1, the fixed copy and the IDF driver write UART2
  let x = run({ alias: true }, "uartregs", {}, 5000);
  assert.equal(x.r.ok, true, JSON.stringify(x.r));
  assert.equal(x.last.kind, "uartregs");
  const res = x.last.result, by = {};
  for (const ph of res.phases) by[ph.driver] = ph;
  assert.deepEqual(res.phases.map((ph) => ph.driver), ["moddable", "moddablefix", "idf"]);
  assert.ok(by.moddable.afterWrite[1] > 0 && by.moddable.afterWrite[2] === 0, JSON.stringify(by.moddable));
  assert.ok(by.moddablefix.afterWrite[2] > 0 && by.moddablefix.afterWrite[1] === 0, JSON.stringify(by.moddablefix));
  assert.ok(by.idf.afterWrite[2] > 0, JSON.stringify(by.idf));
  assert.equal(by.moddable.edgesTxd, 0);
  assert.ok(by.moddablefix.edgesTxd > 0 && by.idf.edgesTxd > 0);
  assert.ok(/CONFIRMED.*UART_NUM_MAX/.test(res.verdict.summary), res.verdict.summary);
  assert.ok(/moddable: bytes went to UART1 .* NOT UART2/.test(res.verdict.perDriver[0]), res.verdict.perDriver[0]);
  assert.deepEqual(by.moddable.afterDrain, [0, 0, 0]);        // everything drained before the port was closed
  assert.equal(x.e.state().opened, 3);
  assert.ok(x.e.state().closedCount >= 3 && x.e.state().port === null, "port closed after every phase and at the end");
  assert.equal(x.d.active, "");
  const L = x.e.log;
  assert.ok(L.some((l) => /uartregs start: uart2 tx=GPIO17 rx=GPIO16 baud 115200 drivers moddable,moddablefix,idf; stock serial.c "#if UART_NUM_MAX > 2" = FALSE/.test(l)), "start line");
  for (const tag of ["before-open", "moddable opened", "moddable after-write", "moddable drained", "moddablefix after-write", "idf after-write"])
    assert.ok(L.filter((l) => l.startsWith(`uartregs ${tag}:`)).length === 3, "three lines for " + tag);
  assert.ok(L.some((l) => /uartregs moddable after-write: txFifo u0=0 u1=\d+ u2=0 \|/.test(l)));
  const UL = L.filter((l) => l.startsWith("uartregs "));
  assert.ok(UL.every((l) => l.length < 330), "console lines stay compact: " + Math.max(...UL.map((l) => l.length)));
  // 2. everything works (a build where the alias is not the problem)
  x = run({ stockOk: true }, "uartregs", {}, 5000);
  assert.ok(/both Moddable drivers reach the UART/.test(x.last.result.verdict.summary), x.last.result.verdict.summary);
  // 3. an open that throws is recorded, the other drivers still run
  x = run({ alias: true, openFail: "idf" }, "uartregs", {}, 5000);
  const idf = x.last.result.phases.find((ph) => ph.driver === "idf");
  assert.ok(/esp_err 258/.test(idf.error), JSON.stringify(idf));
  assert.ok(/CONFIRMED/.test(x.last.result.verdict.summary));
  // 4. a subset, a bad list, other port / baud
  x = run({}, "uartregs", { drivers: "idf" }, 3000);
  assert.deepEqual(x.last.result.phases.map((ph) => ph.driver), ["idf"]);
  assert.ok(/partial run/.test(x.last.result.verdict.summary));
  x = run({}, "uartregs", { drivers: "bogus" }, 100);
  assert.ok(/drivers= must list/.test(x.r.error));
  x = run({ alias: true }, "uartregs", { baud: "9600" }, 9000);
  assert.equal(x.last.result.baud, 9600);
  assert.ok(/CONFIRMED/.test(x.last.result.verdict.summary), JSON.stringify(x.last.result));
  // 5. busy stream refuses; host build (no natives) says so
  const e = makeEnv(); e.env.busy = () => "stream running; /stop first";
  assert.ok(/stream running/.test(makeDiag(e.env).uartregs({}).error));
  const e2 = makeEnv(); e2.env.UartDiag = { native: false };
  assert.ok(/needs the ESP32 build/.test(makeDiag(e2.env).uartregs({}).error));
  // 6. a throwing native ends the run with an error instead of aborting XS
  x = run({ snapThrow: true }, "uartregs", {}, 3000);
  assert.ok(x.r.error || (x.last && x.last.error) || (x.last.result && x.last.result.error), JSON.stringify(x.r) + JSON.stringify(x.last));
  // 7. decoders
  const a = new Uint32Array(36);
  a[2 * 8] = (7 << 16) | 3; a[2 * 8 + 3] = 1 << 27; a[2 * 8 + 5] = 694; a[24] = (1 << 23) | (1 << 24); a[25] = 1 << 5; a[26] = 0x500; a[34] = 0x6002e000;
  const d = decodeSnap(a, 17, 16);
  assert.equal(d.u[2].txFifo, 7); assert.equal(d.u[2].rxFifo, 3); assert.equal(d.u[2].baud, 115274);
  assert.equal(d.u[2].clk, true); assert.equal(d.u[1].clk, false); assert.equal(d.u[1].rst, true); assert.equal(d.memClk, true);
  assert.equal(d.txPad.oenSel, 1); assert.equal(d.txPad.outSig, 256);
  assert.ok(/txFifo u0=0 u1=0 u2=7 \| rxFifo u0=0 u1=0 u2=3/.test(snapLines("t", d)[0]));
  assert.ok(/clk u0=OFF u1=OFF u2=on/.test(snapLines("t", d)[0]) && /u1=ASSERTED/.test(snapLines("t", d)[0]));
  assert.deepEqual(decodeBuild((3 << 8) | (3 << 16)), { stockUart2Branch: false, uartNumMax: 3, socUartHp: 3 });
  assert.deepEqual(decodeBuild(1 | (3 << 8) | (3 << 16)).stockUart2Branch, true);
  const v = verdictUartRegs({ stockUart2Branch: false, uartNumMax: 3 }, 2, [
    { driver: "moddable", afterWrite: [0, 0, 0], edgesTxd: 0, edgesPad: 0 },
    { driver: "moddablefix", afterWrite: [0, 0, 20], edgesTxd: 300, edgesPad: 300 }]);
  assert.ok(/CONFIRMED/.test(v.summary) && /no UART FIFO/.test(v.perDriver[0]), JSON.stringify(v));
  const v2 = verdictUartRegs({ stockUart2Branch: true }, 2, [
    { driver: "moddable", afterWrite: [0, 0, 0], edgesTxd: 0, edgesPad: 0 }, { driver: "moddablefix", afterWrite: [0, 0, 0], edgesTxd: 0, edgesPad: 0 },
    { driver: "idf", afterWrite: [0, 0, 12], edgesTxd: 100, edgesPad: 100 }]);
  assert.ok(/neither Moddable build reaches UART2 but the IDF driver does/.test(v2.summary), v2.summary);
  console.log("ok uartregs (alias, fixed, idf, errors, decoders)");
}

function linesBytes(n, mutate) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const tok = `R${String(i % 1000).padStart(3, "0")}\n`;
    const b = Array.from(tok, (c) => c.charCodeAt(0));
    out.push(...(mutate ? mutate(i, b) : b));
  }
  return Uint8Array.from(out);
}
function feedRx(e, bytes, chunk = 5, stepMs = 2, startMs = 30) {
  for (let i = 0, k = 0; i < bytes.length; i += chunk, k++) {
    const part = bytes.slice(i, i + chunk);
    e.clock.Timer.set(() => { const p = e.state().port; if (p && p.onRaw) p.onRaw(part, part.length); }, startMs + k * stepMs);
  }
}
function rxrun(f, q, bytes, ms = 8000) {
  const e = makeEnv(f), d = makeDiag(e.env);
  const r = d.rxtest(q);
  assert.equal(r.ok, true, JSON.stringify(r));
  if (bytes) feedRx(e, bytes);
  e.clock.advance(ms);
  return { e, d, r, res: d.status().last && d.status().last.result };
}
function testRxTest() {
  // exact
  let x = rxrun({}, { driver: "moddablefix", n: "50" }, linesBytes(50));
  assert.equal(x.res.total, 250); assert.equal(x.res.goodTokens, 50); assert.equal(x.res.junkBytes, 0); assert.equal(x.res.firstMismatch, -1);
  assert.ok(/^exact: 250 B = 50 lines tokens/.test(x.res.verdict), x.res.verdict);
  assert.equal(x.e.state().port, null, "port closed afterwards");
  assert.equal(x.e.env.lastOpen.driver, "moddablefix"); assert.equal(x.e.env.lastOpen.rxfix, 1);
  assert.ok(x.r.senderCommand.indexOf("--n 50 --pattern lines") >= 0);
  assert.ok(x.e.log.some((l) => /diag rxtest ready: uart2 driver=moddablefix rxfix=1 baud 115200 expecting 50 x lines \(250 B\)/.test(l)));
  assert.ok(x.e.log.some((l) => l.startsWith("diag rxtest rx capture [sim]")), "capture lines are printed");
  assert.ok(x.res.ms < 3000, "ends 1 s after the last byte, not at the window: " + x.res.ms);
  // rxfix=0 reaches the open call
  x = rxrun({}, { driver: "moddablefix", n: "5", rxfix: "0" }, linesBytes(5));
  assert.equal(x.e.env.lastOpen.rxfix, 0);
  // phantom bytes (the v84 hardware symptom: junk after each token)
  x = rxrun({ ghost: 40, stale: 7 }, { driver: "moddablefix", n: "50", rxfix: "0" }, linesBytes(50, (i, b) => (i % 5 === 0 ? [...b, 0, 0, 0] : b)));
  assert.equal(x.res.total, 250 + 30); assert.equal(x.res.extra, 30);
  assert.ok(x.res.junkBytes >= 30 && x.res.firstMismatch === 5, JSON.stringify(x.res));
  assert.ok(/PHANTOM BYTES: 280 received for 250 sent \(30 extra\)/.test(x.res.verdict), x.res.verdict);
  assert.ok(/ghost reads/.test(x.res.verdict) && /seen 7 time/.test(x.res.verdict), x.res.verdict);
  // missing bytes
  x = rxrun({}, { driver: "idf", n: "50" }, linesBytes(50, (i, b) => (i === 20 ? [] : b)));
  assert.equal(x.res.total, 245);
  assert.ok(/5 byte\(s\) missing \(245 of 250\)/.test(x.res.verdict) && /out-of-sequence/.test(x.res.verdict), x.res.verdict);
  // ok pattern, split in odd chunks
  x = rxrun({}, { driver: "moddablefix", n: "30", pattern: "ok" }, Uint8Array.from("ok\n".repeat(30), (c) => c.charCodeAt(0)));
  assert.ok(/^exact: 90 B = 30 ok tokens/.test(x.res.verdict), x.res.verdict);
  // nothing from the Pi
  x = rxrun({}, { driver: "moddablefix", n: "30", wait: "3" }, null, 5000);
  assert.ok(/nothing received/.test(x.res.verdict), x.res.verdict); assert.equal(x.res.total, 0);
  // refuses while a stream runs; host build says so
  const e = makeEnv(); e.env.busy = () => "stream running; /stop first";
  assert.ok(/stream running/.test(makeDiag(e.env).rxtest({}).error));
  const e2 = makeEnv(); e2.env.UartDiag = { native: false };
  assert.ok(/needs the ESP32 build/.test(makeDiag(e2.env).rxtest({}).error));
  // checker alone: a phantom byte in the middle costs one token, the scanner resynchronises
  const chk = makeRxChecker("lines", 10);
  chk.feed(linesBytes(10, (i, b) => (i === 3 ? [0, ...b] : b)), 51);
  const r = chk.result();
  assert.equal(r.goodTokens, 10); assert.equal(r.junkBytes, 1); assert.equal(r.firstMismatch, 15); assert.equal(r.total, 51);
  assert.ok(/PHANTOM BYTES: 51 received for 50 sent \(1 extra\)/.test(verdictRx(r, null)));
  console.log("ok rxtest (exact, phantom, missing, ok pattern, nothing, rxfix option)");
}

testSquare(); testPinread(); testLoopbackGood(); testLoopbackFaults(); testFifoProbe(); testRegs(); testBusyAndStop(); testVerdicts(); testV78HardwareCases(); testNothingThrows(); testBoundedReceive(); testUartClk(); testV79HardwareFifoAnomaly(); testTxOe(); testUartRegs(); testRxTest();
console.log("all diag tests passed");

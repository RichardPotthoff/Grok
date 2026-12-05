/*
 * Hardware diagnostics for "the FTDI sees nothing" (v78). Pure logic with injected dependencies (Timer,
 * Digital, a serial port factory, UartDiag), so it also runs under Node (host/test-diag.js).
 *
 *   square    /square?pin=17&hz=2[&burst=1]        toggle a pin through io/digital (UART closed first)
 *   pinread   /pinread?pin=16[&pull=0]             log level changes of a pin (type in tio on the FTDI)
 *   loopback  /loopback?baud=115200&port=2[&internal=1][&n=64][&driver=idf][&route=matrix]
 *   fifoprobe /fifoprobe?baud=9600&port=2          fill the TX FIFO, watch it drain (baud accuracy)
 *   regs      /regs?port=2&tx=17&rx=16             decoded UART + pin registers
 * Results go to the console (one line each) and to /status under "diag".
 */

const INT_BITS = ["RXFIFO_FULL", "TXFIFO_EMPTY", "PARITY_ERR", "FRM_ERR", "RXFIFO_OVF", "DSR_CHG", "CTS_CHG", "BRK_DET",
  "RXFIFO_TOUT", "SW_XON", "SW_XOFF", "GLITCH_DET", "TX_BRK_DONE", "TX_BRK_IDLE_DONE", "TX_DONE", "RS485_PARITY_ERR",
  "RS485_FRM_ERR", "RS485_CLASH", "AT_CMD_CHAR_DET"];
const CLK_BIT = [2, 5, 23], UART_MEM_CLK_BIT = 24;

export const intNames = (v) => INT_BITS.filter((n, i) => v & (1 << i)).join("|") || "-";
const hex = (v) => "0x" + (v >>> 0).toString(16);

/** a: Uint32Array filled by UartDiag.regs(port, tx, rx, a) (layout in uartdiag-native.c) */
export function decodeRegs(a, port, apb = 80000000) {
  const div = (a[6] & 0xfffff) + ((a[6] >>> 20) & 0xf) / 16;
  const cb = 1 << CLK_BIT[port];
  return {
    port,
    txFifo: (a[0] >>> 16) & 0xff, rxFifo: a[0] & 0xff, txdLevel: a[0] >>> 31, rxdLevel: (a[0] >>> 15) & 1,
    txState: (a[0] >>> 24) & 0xf,           // 0 = TX_IDLE
    intRaw: intNames(a[1]), intSt: intNames(a[2]), intEna: intNames(a[3]),
    txEmptyThreshold: (a[5] >>> 8) & 0x7f,
    loopbackBit: (a[4] >>> 14) & 1,
    baudEstimate: div > 0 ? Math.round(apb / div) : 0,
    apbClockSource: (a[4] >>> 27) & 1,
    clockEnabled: !!(a[7] & cb), uartMemClockEnabled: !!(a[7] & (1 << UART_MEM_CLK_BIT)), resetAsserted: !!(a[8] & cb),
    txPad: { outSignal: a[9] & 0x1ff, oenSel: (a[9] >>> 10) & 1, ioMuxFunc: (a[10] >>> 12) & 7, inputEnable: (a[10] >>> 9) & 1, level: a[13] },
    rxPad: { ioMuxFunc: (a[11] >>> 12) & 7, inputEnable: (a[11] >>> 9) & 1, level: a[14] },
    rxSignalIn: { viaMatrix: (a[12] >>> 7) & 1, pad: a[12] & 0x3f },
    raw: Array.from(a.slice(0, 19), hex),
  };
}
export function regsLine(d) {
  return `uart${d.port} regs: txFifo=${d.txFifo} rxFifo=${d.rxFifo} txd=${d.txdLevel} rxd=${d.rxdLevel} txState=${d.txState}` +
    ` intRaw=[${d.intRaw}] intEna=[${d.intEna}] intSt=[${d.intSt}] baud~${d.baudEstimate} clk=${d.clockEnabled ? "on" : "OFF"}` +
    ` memclk=${d.uartMemClockEnabled ? "on" : "OFF"} reset=${d.resetAsserted ? "ASSERTED" : "off"} loop=${d.loopbackBit}` +
    ` | txpad: outSig=${d.txPad.outSignal} iomuxFunc=${d.txPad.ioMuxFunc} ie=${d.txPad.inputEnable} level=${d.txPad.level}` +
    ` | rxpad: iomuxFunc=${d.rxPad.ioMuxFunc} ie=${d.rxPad.inputEnable} level=${d.rxPad.level} rxIn=${d.rxSignalIn.viaMatrix ? "matrix pad " + d.rxSignalIn.pad : "iomux"}`;
}

const errText = (e) => (e && e.message) ? String(e.message) : String(e);
const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const flt = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * env: { Timer, now(), log(s), Digital|null, UartDiag|null, defaults: {baud, port, tx, rx, driver, route},
 *        busy(): string|null, openPort(opts): port, closePort() }
 */
export function makeDiag(env) {
  const { Timer, now, log } = env;
  const regBuf = new Uint32Array(20), edgeBuf = new Uint32Array(4);
  const native = !!(env.UartDiag && env.UartDiag.native);
  let act = null;
  let last = null;                       // last finished result

  function stop() {
    if (!act) return false;
    const a = act;
    act = null;
    for (const t of a.timers) Timer.clear(t);
    try { if (a.cleanup) a.cleanup(); } catch (e) {}
    log(`diag ${a.kind} stop`);
    return true;
  }
  function begin(kind, info, cleanup) {
    const a = { kind, info, timers: [], cleanup, startedAt: now() };
    act = a;
    return a;
  }
  const later = (a, ms, fn) => { a.timers.push(Timer.set(() => { if (act === a) fn(); }, ms)); };
  function finish(a, result) {
    if (act !== a) return;
    last = { kind: a.kind, ...a.info, result };
    log(`diag ${a.kind} RESULT ${JSON.stringify(result)}`);
    act = null;
    for (const t of a.timers) Timer.clear(t);
    try { if (a.cleanup) a.cleanup(); } catch (e) {}
  }
  function guard() {
    const why = env.busy();
    if (why) return { error: why };
    stop();
    return null;
  }
  const pins = (q, port) => {
    const d = env.defaults;
    return { tx: int(q.tx, port === d.port ? d.tx : 17), rx: int(q.rx, port === d.port ? d.rx : 16) };
  };

  // ---- /square ----
  function square(q) {
    if (!env.Digital) return { error: "io/digital is not in this build" };
    const g = guard(); if (g) return g;
    const pin = int(q.pin, env.defaults.tx), burst = q.burst === "1", hz = clamp(flt(q.hz, 2), 0.1, 200);
    env.closePort();                      // the UART holds the pin
    let d;
    try { d = new env.Digital({ pin, mode: env.Digital.Output }); } catch (e) { return { error: `Digital(${pin}): ${errText(e)}` }; }
    const info = { pin, hz: burst ? undefined : hz, burst, toggles: 0, level: 1 };
    const a = begin("square", info, () => { try { d.write(1); d.close(); } catch (e) {} });
    d.write(1);
    if (burst) {
      const N = 2000;
      let first = true;
      a.timers.push(Timer.repeat(() => {
        const t0 = now();
        for (let i = 0; i < N; i++) { info.level ^= 1; d.write(info.level); }
        info.toggles += N;
        if (first) { first = false; const el = now() - t0; log(`diag square: burst of ${N} toggles on pin ${pin} took ${el} ms (~${el > 0 ? Math.round(N / el) : "?"} kHz); one burst every 200 ms`); }
      }, 200));
    } else {
      const half = Math.max(1, Math.round(500 / hz));
      a.timers.push(Timer.repeat(() => { info.level ^= 1; d.write(info.level); info.toggles++; }, half));
    }
    log(`diag square: pin ${pin} ${burst ? "bursts (2000 toggles / 200 ms)" : "toggling every " + Math.max(1, Math.round(500 / hz)) + " ms (" + hz + " Hz)"}; the FTDI RX LED should flicker if pin ${pin} is wired to its RXD`);
    return { ok: true, kind: "square", pin, burst, hz };
  }

  // ---- /pinread ----
  function pinread(q) {
    if (!env.Digital) return { error: "io/digital is not in this build" };
    const g = guard(); if (g) return g;
    const pin = int(q.pin, env.defaults.rx), pull = q.pull !== "0";
    env.closePort();
    const info = { pin, pull, edges: 0, level: -1, lastEdgeMs: 0 };
    let d;
    try {
      d = new env.Digital({
        pin, mode: pull ? env.Digital.InputPullUp : env.Digital.Input,
        edge: env.Digital.Rising | env.Digital.Falling,
        onReadable() {
          info.edges++;
          info.level = this.read();
          info.lastEdgeMs = now();
          if (info.edges <= 60) log(`diag pinread: pin ${pin} -> ${info.level} (edge ${info.edges})`);
          else if (info.edges === 61) log("diag pinread: more edges, not logging each");
        },
      });
    } catch (e) { return { error: `Digital(${pin}): ${errText(e)}` }; }
    const a = begin("pinread", info, () => { try { d.close(); } catch (e) {} });
    info.level = d.read();
    log(`diag pinread: pin ${pin} level=${info.level} (pull-up ${pull ? "on" : "off"}); type in tio / send from the FTDI: a UART idles high and each byte drops it low`);
    a.timers.push(Timer.repeat(() => { const l = d.read(); if (l !== info.level) { info.level = l; } }, 100));
    return { ok: true, kind: "pinread", pin, level: info.level };
  }

  // ---- /regs ----
  function regs(q) {
    if (!native) return { error: "registers need the ESP32 build" };
    const port = int(q.port, env.defaults.port), { tx, rx } = pins(q, port);
    env.UartDiag.regs(port, tx, rx, regBuf);
    const d = decodeRegs(regBuf, port);
    log(regsLine(d));
    return { ok: true, regs: d };
  }
  function snapshotLine(p) {
    if (!native || !p) return "";
    p.regs(regBuf);
    return regsLine(decodeRegs(regBuf, p.portNo));
  }

  function openFor(q, extra) {
    const port = int(q.port, env.defaults.port), { tx, rx } = pins(q, port);
    const o = { baud: int(q.baud, env.defaults.baud), port, transmit: tx, receive: rx,
      driver: q.driver || env.defaults.driver, route: q.route || env.defaults.route, ...extra };
    return env.openPort(o);
  }

  // ---- /loopback ----
  function loopback(q) {
    const g = guard(); if (g) return g;
    const internal = q.internal === "1", n = clamp(int(q.n, 64), 1, 120);
    let p;
    try { p = openFor(q, { callbacks: q.callbacks !== "0", rxPollMs: 0 }); } catch (e) { return { error: `open: ${errText(e)}` }; }
    const baud = p.baud;
    const info = { port: p.portNo, tx: p.tx, rx: p.rx, baud, internal, n, driver: p.driver, route: p.route };
    const a = begin("loopback", info, () => { try { p.loop(false); } catch (e) {} env.closePort(); });
    const got = [];
    p.loop(internal);
    p.onRaw = (bytes, k) => { for (let i = 0; i < k; i++) got.push(bytes[i]); };
    p.poll();                              // flush anything stale
    got.length = 0;
    const pattern = new Uint8Array(n);
    for (let i = 0; i < n; i++) pattern[i] = (i * 7 + 0x31) & 0xff;
    const before = { tx: p.txCount(), rx: p.rxCount() };
    const wrote = p.writeRaw(pattern) ? n : 0;
    const after = { tx: p.txCount(), rx: p.rxCount() };
    let edges = null;
    if (native) {
      const win = Math.min(40000, Math.ceil(n * 10 * 1e6 / baud) + 1500);
      env.UartDiag.edges(p.portNo, p.tx, win, edgeBuf);
      edges = { windowUs: win, txdSignal: edgeBuf[0], txPad: edgeBuf[1], rxdSignal: edgeBuf[2], samples: edgeBuf[3] };
    }
    log(`diag loopback: wrote ${wrote}/${n} B at ${baud} baud on UART${p.portNo} (tx GPIO${p.tx} rx GPIO${p.rx}, ${internal ? "INTERNAL loopback" : "external jumper GPIO" + p.tx + " to GPIO" + p.rx}); txFifo ${before.tx}->${after.tx}${edges ? " edges txd=" + edges.txdSignal + " pad=" + edges.txPad + " rxd=" + edges.rxdSignal : ""}`);
    const txMs = n * 10000 / baud;
    const snaps = [];
    const marks = [txMs / 2, txMs + 20, txMs + 100, txMs + 300];
    const t0 = now();
    marks.forEach((m, i) => later(a, Math.ceil(m), () => {
      p.poll();
      snaps.push({ ms: now() - t0, txFifo: p.txCount(), rxFifo: p.rxCount(), got: got.length });
      if (i < marks.length - 1) return;
      let match = got.length === n, bad = -1;
      for (let k = 0; k < Math.min(got.length, n); k++) if (got[k] !== pattern[k]) { bad = k; match = false; break; }
      const regLine = snapshotLine(p);
      const dg = p.diag;
      const result = { wrote, read: got.length, match, firstMismatch: bad, snaps, edges, txFifoStart: before.tx, txFifoAfterWrite: after.tx,
        viaCallback: dg.rxCallback, viaPoll: dg.rxPolled, onWritable: dg.onWritable, verdict: verdictLoopback({ internal, wrote, n, got: got.length, match, edges, snaps, dg }) };
      if (regLine) log("diag loopback: " + regLine);
      finish(a, result);
    }));
    return { ok: true, kind: "loopback", ...info, expectMs: Math.ceil(txMs + 300) };
  }

  // ---- /fifoprobe ----
  function fifoprobe(q) {
    const g = guard(); if (g) return g;
    let p;
    try { p = openFor(q, { callbacks: false, rxPollMs: 0 }); } catch (e) { return { error: `open: ${errText(e)}` }; }
    const baud = p.baud;
    const info = { port: p.portNo, baud, driver: p.driver, route: p.route };
    const a = begin("fifoprobe", info, () => env.closePort());
    const chunk = new Uint8Array(8).fill(0x55);
    const startTx = p.txCount();
    let accepted = 0;
    for (let i = 0; i < 40; i++) { if (!p.writeRaw(chunk)) break; accepted += 8; }
    const filledTx = p.txCount();
    const expectMs = Math.round(accepted * 10000 / baud);
    log(`diag fifoprobe: UART${p.portNo} baud ${baud}: accepted ${accepted} B before "output full" (txFifo ${startTx}->${filledTx}); if the line works it drains in ~${expectMs} ms`);
    const t0 = now();
    const samples = [];
    let drainedAt = -1, tick = 0;
    a.timers.push(Timer.repeat(() => {
      if (act !== a) return;
      const el = now() - t0, c = p.txCount();
      if (tick++ % 8 === 0 || (c === 0 && drainedAt < 0)) samples.push({ ms: el, txFifo: c });
      if (c === 0 && drainedAt < 0 && native) drainedAt = el;
      const limit = Math.max(1500, expectMs * 3 + 300);
      if (drainedAt >= 0 || el > limit) {
        let roomReturned = false;
        try { roomReturned = p.writeRaw(chunk); } catch (e) {}
        const result = { accepted, expectedDrainMs: expectMs, drainedAtMs: drainedAt, txFifoStart: startTx, txFifoFull: filledTx, samples, roomReturned,
          verdict: verdictFifo({ accepted, expectMs, drainedAt, filledTx, roomReturned, native, last: samples.length ? samples[samples.length - 1].txFifo : -1 }) };
        const regLine = snapshotLine(p);
        if (regLine) log("diag fifoprobe: " + regLine);
        finish(a, result);
      }
    }, 5));
    return { ok: true, kind: "fifoprobe", ...info, accepted, expectedDrainMs: expectMs };
  }

  return {
    square, pinread, loopback, fifoprobe, regs, snapshotLine, stop,
    get active() { return act ? act.kind : ""; },
    status() {
      return { active: act ? { kind: act.kind, ...act.info } : null, last, native };
    },
  };
}

export function verdictLoopback(r) {
  const e = r.edges;
  if (r.wrote === 0) return "write refused: TX FIFO did not accept the pattern";
  if (r.match) {
    return r.internal
      ? "UART internal loopback OK: clock, FIFO, baud and the TX/RX state machines work. Next: run without internal=1 (jumper) to test the pins."
      : "external loopback OK: GPIO TX -> GPIO RX through the UART works at this baud. The ESP32 pins and UART are fine; look at the FTDI side (cable pins, adapter, tio device)." +
        (r.dg.rxCallback === 0 ? " (bytes arrived only via polling: the UART interrupt does not reach JS)" : "");
  }
  if (r.got > 0) return `received ${r.got} of ${r.n} bytes, data differs: baud mismatch, noise or a floating line`;
  if (e) {
    if (e.txdSignal === 0) return "UART TXD signal never toggled: the transmitter is not sending (check clock/reset/baud in /regs)";
    if (r.internal) return "TXD toggles but the internal loopback received nothing: UART RX path / loopback bit not working";
    if (e.txPad === 0) return "UART TXD toggles but the GPIO pad does not follow: pin routing problem. Try route=matrix (&route=matrix) or another port (port=1)";
    if (e.rxdSignal === 0) return "the TX pad toggles but the UART RXD signal does not: jumper missing / wrong pin / RX pad not connected";
    return "edges seen on RXD but no bytes received: baud / framing";
  }
  return "nothing received (build without native diagnostics: cannot tell pin from UART)";
}

export function verdictFifo(r) {
  if (r.accepted === 0) return "nothing accepted: TX FIFO already full or write failed";
  if (r.native) {
    if (r.drainedAt < 0) return `FIFO never drained (txFifo stayed ${r.last}): the UART transmitter is not running (clock / reset / baud?)`;
    const ratio = r.expectMs > 0 ? r.drainedAt / r.expectMs : 0;
    return `FIFO drained in ${r.drainedAt} ms, expected ~${r.expectMs} ms (ratio ${ratio.toFixed(2)}): the transmitter runs${ratio > 0.8 && ratio < 1.4 ? " at the right baud" : " but at an unexpected rate"}. If the FTDI still sees nothing, the pin / wire is the problem (/square, /loopback).`;
  }
  return r.roomReturned
    ? "room returned after waiting: the transmitter drains the FIFO (inferred without registers)"
    : "no room after waiting: the transmitter does not drain";
}

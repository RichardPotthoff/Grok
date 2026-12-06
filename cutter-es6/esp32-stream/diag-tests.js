/*
 * Hardware diagnostics for "the FTDI sees nothing" (v78, hardened in v79). Pure logic with injected dependencies (Timer,
 * Digital, a serial port factory, UartDiag), so it also runs under Node (host/test-diag.js).
 *
 *   square    /square?pin=17&hz=2[&burst=1]        toggle a pin through io/digital (UART closed first)
 *   pinread   /pinread?pin=16[&pull=0]             log level changes of a pin (type in tio on the FTDI)
 *   loopback  /loopback?baud=115200&port=2[&internal=1][&n=64][&driver=idf][&route=matrix]
 *   fifoprobe /fifoprobe?baud=9600&port=2          fill the TX FIFO, watch it drain (baud accuracy)
 *   regs      /regs?port=2&tx=17&rx=16             decoded UART + pin registers
 *   uartclk   /uartclk?port=2[&pulse=1]            force the UART bus clock on / reset off (before: after: values)
 *   uartregs  /uartregs?port=2[&drivers=moddable,moddablefix,idf][&baud=115200][&cb=1]   (v84) open the port with each driver in turn,
 *             write a short line, snapshot all three UARTs before / after the write / after the drain: which UART got the bytes?
 *   rxtest    /rxtest?driver=moddablefix&n=200&pattern=lines|ok[&rxfix=0|1][&cb=0][&poll=0][&wait=10]   (v85) open the port, count and check what
 *             the Pi sends (pi/rxsend.py): total / junk / missing bytes, first mismatch, receive capture, verdict
 *   txoe      option txoe=0 on /uarttest /start /loopback /fifoprobe to skip the pad-enable fix (default is on)
 * Results go to the console (one line each) and to /status under "diag".
 *
 * v79: nothing here may throw into XS (an unhandled exception in a timer or HTTP callback aborts the board
 * and resets it): every handler and every timer body is wrapped in try/catch; native output buffers are
 * Uint8Array (xsmc rejects Uint32Array: "invalid buffer"); buffers are allocated once, none grows with the
 * number of received bytes (v78's per-byte array push could request 40 KB of chunk heap).
 */

const INT_BITS = ["RXFIFO_FULL", "TXFIFO_EMPTY", "PARITY_ERR", "FRM_ERR", "RXFIFO_OVF", "DSR_CHG", "CTS_CHG", "BRK_DET",
  "RXFIFO_TOUT", "SW_XON", "SW_XOFF", "GLITCH_DET", "TX_BRK_DONE", "TX_BRK_IDLE_DONE", "TX_DONE", "RS485_PARITY_ERR",
  "RS485_FRM_ERR", "RS485_CLASH", "AT_CMD_CHAR_DET"];
const CLK_BIT = [2, 5, 23], UART_MEM_CLK_BIT = 24;

export const intNames = (v) => INT_BITS.filter((n, i) => v & (1 << i)).join("|") || "-";
const hex = (v) => "0x" + (v >>> 0).toString(16);

/** a: Uint32Array filled by UartDiag.regs(port, tx, rx, a) (layout in uartdiag-native.c) */
export function decodeRegs(a, port, apb = 80000000, txPin = 17) {
  const div = (a[6] & 0xfffff) + ((a[6] >>> 20) & 0xf) / 16;
  const cb = 1 << CLK_BIT[port];
  const src = (a[4] >>> 27) & 1 ? apb : 1000000;      // tick_ref_always_on = 1: APB, 0: 1 MHz REF_TICK
  const gpioEn0 = a[15] >>> 0, gpioEn1 = a[16] >>> 0;
  const txOeBit = txPin < 32 ? (gpioEn0 >>> txPin) & 1 : (gpioEn1 >>> (txPin - 32)) & 1;
  const oenSel = (a[9] >>> 10) & 1, oenInv = (a[9] >>> 11) & 1;
  return {
    port, txPin,
    txFifo: (a[0] >>> 16) & 0xff, rxFifo: a[0] & 0xff, txdLevel: a[0] >>> 31, rxdLevel: (a[0] >>> 15) & 1,
    txState: (a[0] >>> 24) & 0xf,           // 0 = TX_IDLE
    intRaw: intNames(a[1]), intSt: intNames(a[2]), intEna: intNames(a[3]),
    txEmptyThreshold: (a[5] >>> 8) & 0x7f,
    loopbackBit: (a[4] >>> 14) & 1,
    baudEstimate: div > 0 ? Math.round(src / div) : 0,
    apbClockSource: (a[4] >>> 27) & 1,
    clockEnabled: !!(a[7] & cb), uartMemClockEnabled: !!(a[7] & (1 << UART_MEM_CLK_BIT)), resetAsserted: !!(a[8] & cb),
    txPad: { outSignal: a[9] & 0x1ff, oenSel, oenInv, ioMuxFunc: (a[10] >>> 12) & 7, inputEnable: (a[10] >>> 9) & 1, level: a[13], gpioEnBit: txOeBit },
    rxPad: { ioMuxFunc: (a[11] >>> 12) & 7, inputEnable: (a[11] >>> 9) & 1, level: a[14] },
    rxSignalIn: { viaMatrix: (a[12] >>> 7) & 1, pad: a[12] & 0x3f },
    hex: { status: hex(a[0]), conf0: hex(a[4]), conf1: hex(a[5]), clkdiv: hex(a[6]), clkEn: hex(a[7]), rstEn: hex(a[8]),
      txOutSel: hex(a[9]), txIoMux: hex(a[10]), rxIoMux: hex(a[11]), rxInSel: hex(a[12]), memConf: hex(a[17]), fifoAddr: hex(a[18]),
      gpioEn: hex(gpioEn0), gpioEn1: hex(gpioEn1) },
    raw: Array.from(a.slice(0, 19), hex),
  };
}
/** the facts that decide the clock / reset / pin question, short enough to keep in a result */
export function hwSummary(d) {
  return { clockEnabled: d.clockEnabled, memClock: d.uartMemClockEnabled, resetAsserted: d.resetAsserted, clkEn: d.hex.clkEn, rstEn: d.hex.rstEn,
    clkdiv: d.hex.clkdiv, conf0: d.hex.conf0, status: d.hex.status, txFifo: d.txFifo, rxFifo: d.rxFifo, baud: d.baudEstimate,
    txIoMux: d.hex.txIoMux, txOutSel: d.hex.txOutSel, txPadFunc: d.txPad.ioMuxFunc, txOutSignal: d.txPad.outSignal,
    oenSel: d.txPad.oenSel, oenInv: d.txPad.oenInv, gpioEnBit: d.txPad.gpioEnBit, gpioEn: d.hex.gpioEn, memConf: d.hex.memConf };
}
export function regsLine(d) {
  return `uart${d.port} regs: txFifo=${d.txFifo} rxFifo=${d.rxFifo} txd=${d.txdLevel} rxd=${d.rxdLevel} txState=${d.txState}` +
    ` intRaw=[${d.intRaw}] intEna=[${d.intEna}] intSt=[${d.intSt}] baud~${d.baudEstimate} clk=${d.clockEnabled ? "on" : "OFF"}` +
    ` memclk=${d.uartMemClockEnabled ? "on" : "OFF"} reset=${d.resetAsserted ? "ASSERTED" : "off"} loop=${d.loopbackBit}` +
    ` | txpad: outSig=${d.txPad.outSignal} oenSel=${d.txPad.oenSel} oenInv=${d.txPad.oenInv}` +
    ` gpioEn${d.txPin}=${d.txPad.gpioEnBit} iomuxFunc=${d.txPad.ioMuxFunc} ie=${d.txPad.inputEnable} level=${d.txPad.level}` +
    ` | rxpad: iomuxFunc=${d.rxPad.ioMuxFunc} ie=${d.rxPad.inputEnable} level=${d.rxPad.level} rxIn=${d.rxSignalIn.viaMatrix ? "matrix pad " + d.rxSignalIn.pad : "iomux"}` +
    ` | hex: status=${d.hex.status} conf0=${d.hex.conf0} clkdiv=${d.hex.clkdiv} clkEn=${d.hex.clkEn} rstEn=${d.hex.rstEn} memConf=${d.hex.memConf} txIoMux=${d.hex.txIoMux} txOutSel=${d.hex.txOutSel} gpioEn=${d.hex.gpioEn}`;
}

/**
 * v84: UartDiag.snap words (layout in uartdiag-native.c) -> per-UART facts. a: Uint32Array(36).
 */
export function decodeSnap(a, tx = 17, rx = 16) {
  const bits = [2, 5, 23];
  const u = [0, 1, 2].map((n) => {
    const b = 8 * n, st = a[b] >>> 0;
    const div = (a[b + 5] & 0xfffff) + ((a[b + 5] >>> 20) & 0xf) / 16;
    const src = (a[b + 3] >>> 27) & 1 ? 80000000 : 1000000;
    return { n, txFifo: (st >>> 16) & 0xff, rxFifo: st & 0xff, txState: (st >>> 24) & 0xf, txd: st >>> 31,
      intRaw: intNames(a[b + 1]), intEna: intNames(a[b + 2]), conf0: hex(a[b + 3]), conf1: hex(a[b + 4]), clkdiv: hex(a[b + 5]),
      baud: div > 0 ? Math.round(src / div) : 0, memConf: hex(a[b + 6]), txMem: hex(a[b + 7]),
      clk: !!(a[24] & (1 << bits[n])), rst: !!(a[25] & (1 << bits[n])) };
  });
  const gpioEn = a[31] >>> 0, gpioIn = a[32] >>> 0;
  const bit = (r, pin) => (pin < 32 ? (r >>> pin) & 1 : 0);
  return { u, memClk: !!(a[24] & (1 << 24)), clkEn: hex(a[24]), rstEn: hex(a[25]), fifoAddr2: hex(a[34]), rxMem2: hex(a[33]),
    txPad: { pin: tx, outSig: a[26] & 0x1ff, oenSel: (a[26] >>> 10) & 1, oenInv: (a[26] >>> 11) & 1, iomux: hex(a[27]), func: (a[27] >>> 12) & 7, gpioEn: bit(gpioEn, tx), level: bit(gpioIn, tx) },
    rxPad: { pin: rx, func: (a[29] >>> 12) & 7, level: bit(gpioIn, rx), u2rxdIn: hex(a[30]) } };
}
/** three short console lines for one snapshot */
export function snapLines(tag, d) {
  const on = (b) => (b ? "on" : "OFF"), by = (f) => d.u.map(f).join(" ");
  const l1 = `uartregs ${tag}: txFifo ${by((x) => `u${x.n}=${x.txFifo}`)} | rxFifo ${by((x) => `u${x.n}=${x.rxFifo}`)} | txState ${by((x) => `u${x.n}=${x.txState}`)}` +
    ` | clk ${by((x) => `u${x.n}=${on(x.clk)}`)} memclk=${on(d.memClk)} | reset ${by((x) => `u${x.n}=${x.rst ? "ASSERTED" : "off"}`)} (clkEn=${d.clkEn} rstEn=${d.rstEn})`;
  const x = d.u[2];
  const l2 = `uartregs ${tag}: u2 conf0=${x.conf0} conf1=${x.conf1} clkdiv=${x.clkdiv} (~${x.baud} baud) memConf=${x.memConf} intRaw=[${x.intRaw}] intEna=[${x.intEna}] txMem=${x.txMem} rxMem=${d.rxMem2} fifoAddr=${d.fifoAddr2}`;
  const y = d.u[1];
  const l3 = `uartregs ${tag}: u1 conf0=${y.conf0} clkdiv=${y.clkdiv} (~${y.baud} baud) intEna=[${y.intEna}] txMem=${y.txMem} | pads: tx${d.txPad.pin} outSig=${d.txPad.outSig} oenSel=${d.txPad.oenSel} gpioEn=${d.txPad.gpioEn}` +
    ` func=${d.txPad.func} lvl=${d.txPad.level} | rx${d.rxPad.pin} func=${d.rxPad.func} lvl=${d.rxPad.level} u2rxdIn=${d.rxPad.u2rxdIn}`;
  return [l1, l2, l3];
}
/** build = UartDiag.build() word; phases = [{driver, error?|wrote, afterWrite: [u0,u1,u2 txFifo], edgesTxd, edgesPad}] */
export function decodeBuild(w) { return { stockUart2Branch: !!(w & 1), uartNumMax: (w >>> 8) & 0xff, socUartHp: (w >>> 16) & 0xff }; }
export function verdictUartRegs(build, port, phases) {
  const out = [];
  const where = (ph) => {
    if (ph.error) return `open failed (${ph.error})`;
    const hits = ph.afterWrite.map((c, i) => (c > 0 ? i : -1)).filter((i) => i >= 0);
    const wire = ph.edgesTxd > 0 || ph.edgesPad > 0;
    if (hits.includes(port) || wire) return hits.includes(port) && wire ? `bytes reached UART${port} (FIFO ${ph.afterWrite[port]}) and TXD toggled (${ph.edgesTxd}/${ph.edgesPad} edges)` : hits.includes(port) ? `bytes reached UART${port} FIFO (${ph.afterWrite[port]}) but TXD did not toggle` : `TXD toggled (${ph.edgesTxd}/${ph.edgesPad} edges) although the UART${port} FIFO counter read 0 after the write`;
    if (hits.length) return `bytes went to UART${hits[0]} (FIFO ${ph.afterWrite[hits[0]]}), NOT UART${port}; UART${port} FIFO stayed 0, no TXD edges`;
    return `bytes reached no UART FIFO and TXD stayed quiet (UART${port} FIFO 0)`;
  };
  const by = {};
  for (const ph of phases) { ph.where = where(ph); by[ph.driver] = ph; out.push(`${ph.driver}: ${ph.where}`); }
  const ok = (ph) => ph && !ph.error && (ph.afterWrite[port] > 0 || ph.edgesTxd > 0);
  const m = by.moddable, f = by.moddablefix, i = by.idf;
  let summary;
  if (m && f && !ok(m) && ok(f))
    summary = `CONFIRMED: stock Moddable serial.c does not drive UART${port} on this IDF${build.stockUart2Branch ? "" : " (its `#if UART_NUM_MAX > 2` is " + build.stockUart2Branch + " here: UART_NUM_MAX=" + build.uartNumMax + " is an enum, not a macro, so the UART2 branch is compiled out)"}; the SOC_UART_HP_NUM fix (driver=moddablefix) does.`;
  else if (m && f && ok(m) && ok(f)) summary = "both Moddable drivers reach the UART: the UART_NUM_MAX alias is not the (only) problem on this board";
  else if (m && f && !ok(m) && !ok(f)) summary = ok(i) ? "neither Moddable build reaches UART" + port + " but the IDF driver does: the cause is not only the UART_NUM_MAX alias (compare the clk/reset/conf0 lines)" : "no driver reached the UART: check the pads / clock lines";
  else summary = "partial run: " + out.join("; ");
  return { summary, perDriver: out };
}

/**
 * v85: checks a received stream against what pi/rxsend.py sends. pattern "lines": R000\n R001\n ... (5 B each, number mod 1000, n lines),
 * pattern "ok": ok\n x n (3 B each). The token scanner resynchronises after a stray byte, so one phantom byte costs one token, not the rest of the run.
 */
export function makeRxChecker(pattern, n) {
  const lines = pattern !== "ok";
  const tokLen = lines ? 5 : 3, expectedBytes = n * tokLen;
  const win = new Uint8Array(tokLen), badCtx = new Uint8Array(8);
  const c = { total: 0, good: 0, junk: 0, seqErrors: 0, first: -1, nBad: 0, nextSeq: 0 };
  const expectByte = (i) => {
    const k = (i / tokLen) | 0, o = i - k * tokLen;
    if (!lines) return "ok\n".charCodeAt(o);
    if (o === 0) return 82;
    if (o === 4) return 10;
    const s = k % 1000;
    return 48 + (o === 1 ? ((s / 100) | 0) : o === 2 ? (((s / 10) | 0) % 10) : s % 10);
  };
  let wn = 0;
  const shapeOk = () => lines
    ? win[0] === 82 && win[4] === 10 && win[1] >= 48 && win[1] <= 57 && win[2] >= 48 && win[2] <= 57 && win[3] >= 48 && win[3] <= 57
    : win[0] === 111 && win[1] === 107 && win[2] === 10;
  return {
    feed(bytes, k) {
      for (let i = 0; i < k; i++) {
        const b = bytes[i], at = c.total++;
        if (c.first < 0 && (at >= expectedBytes || b !== expectByte(at))) c.first = at;
        if (c.first >= 0 && c.nBad < 8) badCtx[c.nBad++] = b;
        win[wn++] = b;
        while (wn === tokLen) {
          if (shapeOk()) {
            c.good++;
            if (lines) { const s = (win[1] - 48) * 100 + (win[2] - 48) * 10 + (win[3] - 48); if (s !== c.nextSeq % 1000) c.seqErrors++; c.nextSeq = s + 1; }
            wn = 0;
          }
          else { c.junk++; for (let j = 1; j < tokLen; j++) win[j - 1] = win[j]; wn--; }
        }
      }
    },
    result() {
      let ctx = "";
      for (let i = 0; i < c.nBad; i++) ctx += (badCtx[i] + 256).toString(16).slice(1);
      return { pattern: lines ? "lines" : "ok", n, expectedBytes, total: c.total, extra: c.total - expectedBytes, goodTokens: c.good, junkBytes: c.junk, partialBytes: wn,
        seqErrors: c.seqErrors, firstMismatch: c.first, atMismatch: ctx };
    },
  };
}
export function verdictRx(r, ctx) {
  const extra = ctx && ctx.ghostBytes ? ` The driver returned ${ctx.ghostBytes} byte(s) in ${ctx.ghostReads} read(s) that started when the FIFO pointers said it was empty (ghost reads).` : "";
  const stale = ctx && ctx.stale ? ` Equal pointers with a non-zero rxfifo_cnt (the state IDF's count calls "full") was seen ${ctx.stale} time(s).` : "";
  if (r.total === 0) return "nothing received: is the Pi sender running (python3 pi/rxsend.py ...), the FTDI TXD on GPIO16, and the right baud?";
  if (r.firstMismatch < 0 && r.junkBytes === 0 && r.total === r.expectedBytes && r.goodTokens === r.n && r.seqErrors === 0)
    return `exact: ${r.total} B = ${r.n} ${r.pattern} tokens, no phantom or lost bytes.` + extra + stale;
  const parts = [];
  if (r.total > r.expectedBytes) parts.push(`PHANTOM BYTES: ${r.total} received for ${r.expectedBytes} sent (${r.total - r.expectedBytes} extra)`);
  if (r.total < r.expectedBytes) parts.push(`${r.expectedBytes - r.total} byte(s) missing (${r.total} of ${r.expectedBytes})`);
  if (r.junkBytes > 0) parts.push(`${r.junkBytes} byte(s) are not part of a valid token`);
  if (r.seqErrors > 0) parts.push(`${r.seqErrors} out-of-sequence token(s) (lost or repeated data)`);
  if (r.firstMismatch >= 0) parts.push(`first mismatch at byte ${r.firstMismatch} (got ${r.atMismatch})`);
  return parts.join("; ") + "." + extra + stale;
}

const errText = (e) => (e && e.message) ? String(e.message) : String(e);
const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const flt = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * env: { Timer, now(), log(s), Digital|null, UartDiag|null, defaults: {baud, port, tx, rx, driver, route, uartclk, txoe},
 *        busy(): string|null, openPort(opts): port, closePort() }
 */
export function makeDiag(env) {
  const { Timer, now, log } = env;
  // all buffers once: native output arrays are Uint8Array (xsmc rejects Uint32Array), words are read through a view
  const regBytes = new Uint8Array(80), regWords = new Uint32Array(regBytes.buffer);
  const edgeBytes = new Uint8Array(16), edgeWords = new Uint32Array(edgeBytes.buffer);
  const pokeBytes = new Uint8Array(24), pokeWords = new Uint32Array(pokeBytes.buffer);
  const clockBytes = new Uint8Array(24), clockWords = new Uint32Array(clockBytes.buffer);
  const snapBytes = new Uint8Array(144), snapWords = new Uint32Array(snapBytes.buffer);
  const GOT = 256, got = new Uint8Array(GOT), pattern = new Uint8Array(120), chunk8 = new Uint8Array(8).fill(0x55);
  const native = !!(env.UartDiag && env.UartDiag.native);
  let act = null;
  let last = null;                       // last finished result
  let gotN = 0, gotOver = 0;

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
  function finish(a, result) {
    if (act !== a) return;
    last = { kind: a.kind, ...a.info, result };
    log(`diag ${a.kind} RESULT ${JSON.stringify(result)}`);
    act = null;
    for (const t of a.timers) Timer.clear(t);
    try { if (a.cleanup) a.cleanup(); } catch (e) {}
  }
  /** a timer body threw: end the activity with the error instead of aborting XS */
  function fail(a, e) {
    const msg = errText(e);
    log(`diag ${a.kind} ERROR in timer: ${msg}`);
    if (act === a) finish(a, { error: msg });
  }
  const later = (a, ms, fn) => { a.timers.push(Timer.set(() => { if (act === a) { try { fn(); } catch (e) { fail(a, e); } } }, ms)); };
  const every = (a, ms, fn) => { a.timers.push(Timer.repeat(() => { if (act === a) { try { fn(); } catch (e) { fail(a, e); } } }, ms)); };
  /** every public entry point: an exception ends up as {error}, the activity is stopped and the port closed */
  function handler(kind, fn) {
    return function (q) {
      try { return fn(q || {}); }
      catch (e) {
        const msg = errText(e);
        try { stop(); } catch (e2) {}
        try { env.closePort(); } catch (e3) {}
        log(`diag ${kind} ERROR ${msg}`);
        last = { kind, error: msg };
        return { error: `${kind}: ${msg}` };
      }
    };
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
  function readRegs(port, tx, rx) {
    env.UartDiag.regs(port, tx, rx, regBytes);
    return decodeRegs(regWords, port, 80000000, tx);
  }
  function portRegs(p) { return p && native && p.regs(regBytes) !== false ? decodeRegs(regWords, p.portNo, 80000000, p.tx) : null; }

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
      every(a, 200, () => {
        const t0 = now();
        for (let i = 0; i < N; i++) { info.level ^= 1; d.write(info.level); }
        info.toggles += N;
        if (first) { first = false; const el = now() - t0; log(`diag square: burst of ${N} toggles on pin ${pin} took ${el} ms (~${el > 0 ? Math.round(N / el) : "?"} kHz); one burst every 200 ms`); }
      });
    } else {
      const half = Math.max(1, Math.round(500 / hz));
      every(a, half, () => { info.level ^= 1; d.write(info.level); info.toggles++; });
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
          try {
            info.edges++;
            info.level = this.read();
            info.lastEdgeMs = now();
            if (info.edges <= 60) log(`diag pinread: pin ${pin} -> ${info.level} (edge ${info.edges})`);
            else if (info.edges === 61) log("diag pinread: more edges, not logging each");
          } catch (e) {}
        },
      });
    } catch (e) { return { error: `Digital(${pin}): ${errText(e)}` }; }
    const a = begin("pinread", info, () => { try { d.close(); } catch (e) {} });
    info.level = d.read();
    log(`diag pinread: pin ${pin} level=${info.level} (pull-up ${pull ? "on" : "off"}); type in tio / send from the FTDI: a UART idles high and each byte drops it low`);
    every(a, 100, () => { info.level = d.read(); });
    return { ok: true, kind: "pinread", pin, level: info.level };
  }

  // ---- /regs ----
  function regs(q) {
    if (!native) return { error: "registers need the ESP32 build" };
    const port = int(q.port, env.defaults.port), { tx, rx } = pins(q, port);
    const d = readRegs(port, tx, rx);
    log(regsLine(d));
    return { ok: true, regs: d };
  }
  function snapshotLine(p) {
    const d = portRegs(p);
    return d ? regsLine(d) : "";
  }

  // ---- /uartclk: the hypothesis "UART<port> is clock-gated or held in reset" ----
  function uartclk(q) {
    if (!native) return { error: "needs the ESP32 build" };
    const port = int(q.port, env.defaults.port), { tx, rx } = pins(q, port), pulse = q.pulse === "1" ? 1 : 0;
    const before = readRegs(port, tx, rx);
    env.UartDiag.clock(port, pulse, clockBytes);
    const c = { clkEnBefore: hex(clockWords[0]), rstEnBefore: hex(clockWords[1]), memConfBefore: hex(clockWords[2]),
      clkEnAfter: hex(clockWords[3]), rstEnAfter: hex(clockWords[4]), memConfAfter: hex(clockWords[5]) };
    const after = readRegs(port, tx, rx);
    log(`diag uartclk uart${port} pulse=${pulse}: ${JSON.stringify(c)}`);
    log("diag uartclk before: " + regsLine(before));
    log("diag uartclk after:  " + regsLine(after));
    return { ok: true, port, pulse, clock: c, before: hwSummary(before), after: hwSummary(after),
      note: "set only the clock / reset bits; open the port afterwards (/uarttest?uartclk=1 does both). UART registers return to defaults when pulse=1." };
  }

  function openFor(q, extra) {
    const port = int(q.port, env.defaults.port), { tx, rx } = pins(q, port);
    const o = { baud: int(q.baud, env.defaults.baud), port, transmit: tx, receive: rx,
      driver: q.driver || env.defaults.driver, route: q.route || env.defaults.route,
      uartclk: int(q.uartclk, env.defaults.uartclk | 0),
      txoe: int(q.txoe, (env.defaults.txoe === undefined || env.defaults.txoe === null) ? 1 : env.defaults.txoe),
      rxfix: int(q.rxfix, (env.defaults.rxfix === undefined || env.defaults.rxfix === null) ? 1 : env.defaults.rxfix),
      ...extra };
    return env.openPort(o);
  }

  // ---- /uartregs (v84): which UART does each driver write to? ----
  const DRIVERS = ["moddable", "moddablefix", "idf"];
  function uartregs(q) {
    if (!native) return { error: "needs the ESP32 build" };
    const g = guard(); if (g) return g;
    const port = int(q.port, env.defaults.port), { tx, rx } = pins(q, port);
    const baud = int(q.baud, env.defaults.baud);
    const names = String(q.drivers || DRIVERS.join(",")).split(",").filter((n) => DRIVERS.indexOf(n) >= 0);
    if (!names.length) return { error: "drivers= must list moddable, moddablefix and/or idf" };
    const snap = (tag) => {
      env.UartDiag.snap(tx, rx, snapBytes);
      const d = decodeSnap(snapWords, tx, rx);
      for (const l of snapLines(tag, d)) log(l);
      return d;
    };
    const build = decodeBuild(env.UartDiag.build());
    const info = { port, tx, rx, baud, drivers: names, build };
    const a = begin("uartregs", info, () => env.closePort());
    log(`diag uartregs start: uart${port} tx=GPIO${tx} rx=GPIO${rx} baud ${baud} drivers ${names.join(",")}; stock serial.c "#if UART_NUM_MAX > 2" = ${build.stockUart2Branch ? "TRUE" : "FALSE (UART2 branch compiled out)"} (UART_NUM_MAX enum=${build.uartNumMax}, SOC_UART_HP_NUM=${build.socUartHp}). Watch the FTDI: tio -m INLCRNL /dev/gcode-uart -b ${baud}`);
    env.closePort();                       // nothing of ours may hold the port while the first snapshot is taken
    const before = snap("before-open");
    const phases = [];
    const payload = new Uint8Array(40);
    const txMsFor = (n) => Math.ceil(n * 10000 / baud);
    const runPhase = (name) => {
      env.closePort();
      const ph = { driver: name };
      phases.push(ph);
      let p;
      try { p = openFor({ ...q, port: String(port) }, { driver: name, baud, callbacks: q.cb === "1", rxPollMs: 0 }); }
      catch (e) { ph.error = errText(e); log(`uartregs ${name}: OPEN FAILED ${ph.error}`); ph.afterWrite = [0, 0, 0]; return; }
      snap(`${name} opened`);
      const text = `UARTREGS ${name} 0123456789ABCDEF\n`;
      const n = Math.min(text.length, payload.length);
      for (let i = 0; i < n; i++) payload[i] = text.charCodeAt(i);
      let accepted = false, werr = "";
      try { accepted = !!p.writeRaw(payload.subarray(0, n)); } catch (e) { werr = errText(e); }
      const dW = snap(`${name} after-write`);
      ph.n = n; ph.accepted = accepted; ph.writeError = werr;
      ph.afterWrite = dW.u.map((x) => x.txFifo);
      const win = Math.min(40000, txMsFor(n) * 1000 + 600);
      env.UartDiag.edges(port, tx, win, edgeBytes);
      ph.edgesTxd = edgeWords[0]; ph.edgesPad = edgeWords[1]; ph.edgeWindowUs = win;
      log(`uartregs ${name}: wrote ${n} B accepted=${accepted}${werr ? " error=" + werr : ""} -> txFifo u0=${ph.afterWrite[0]} u1=${ph.afterWrite[1]} u2=${ph.afterWrite[2]}; UART${port} TXD edges ${ph.edgesTxd}, pad${tx} edges ${ph.edgesPad} in ${win} us`);
      later(a, txMsFor(n) + 40, () => {
        const dD = snap(`${name} drained`);
        ph.afterDrain = dD.u.map((x) => x.txFifo);
        env.closePort();
      });
    };
    const gap = Math.max(300, txMsFor(40) + 200);
    names.forEach((name, i) => later(a, 30 + i * gap, () => runPhase(name)));
    later(a, 30 + names.length * gap, () => {
      const v = verdictUartRegs(build, port, phases);
      log("diag uartregs verdict: " + v.summary);
      for (const l of v.perDriver) log("diag uartregs   " + l);
      finish(a, { port, tx, baud, build, phases: phases.map((x) => ({ driver: x.driver, error: x.error, accepted: x.accepted, afterWrite: x.afterWrite, afterDrain: x.afterDrain, edgesTxd: x.edgesTxd, edgesPad: x.edgesPad, where: x.where })), verdict: v });
    });
    return { ok: true, kind: "uartregs", ...info, expectMs: 30 + names.length * gap + 100, note: "result lands in /status diag.last and on the console; the port is closed afterwards" };
  }

  // ---- /rxtest (v85): does the receive path deliver exactly what the Pi sent? ----
  function rxtest(q) {
    if (!native) return { error: "needs the ESP32 build" };
    const g = guard(); if (g) return g;
    const n = clamp(int(q.n, 200), 1, 5000), pattern = q.pattern === "ok" ? "ok" : "lines";
    const waitMs = clamp(flt(q.wait, 10), 2, 120) * 1000;
    let p;
    try { p = openFor(q, { callbacks: q.cb !== "0", rxPollMs: q.poll === "0" ? 0 : 5 }); } catch (e) { return { error: `open: ${errText(e)}` }; }
    const chk = makeRxChecker(pattern, n);
    const info = { port: p.portNo, tx: p.tx, rx: p.rx, baud: p.baud, driver: p.driver, rxfix: p.diag.rxFix, n, pattern, callbacks: q.cb !== "0", poll: q.poll !== "0", waitMs };
    let lastAt = 0, t0 = now();
    const a = begin("rxtest", info, () => { try { p.onRaw = null; } catch (e) {} env.closePort(); });
    p.rxReset();
    p.poll();                                // flush stale bytes (not counted)
    p.rxReset();
    p.onRaw = (bytes, k) => { if (k > 0) { chk.feed(bytes, k); lastAt = now(); } };
    t0 = now();
    const tokLen = pattern === "ok" ? 3 : 5;
    const cmd = `python3 pi/rxsend.py --port /dev/gcode-uart --baud ${p.baud} --n ${n} --pattern ${pattern} --delay 1`;
    log(`diag rxtest ready: uart${p.portNo} driver=${p.driver}${p.diag.rxFix >= 0 ? " rxfix=" + p.diag.rxFix : ""} baud ${p.baud} expecting ${n} x ${pattern} (${n * tokLen} B), window ${waitMs / 1000} s. On the Pi: ${cmd}`);
    every(a, 50, () => {
      const el = now() - t0, r0 = chk.result();
      const quiet = lastAt > 0 && now() - lastAt >= 1000;
      if (!quiet && el < waitMs) return;
      p.poll();
      const r = chk.result();
      const cap = p.rxSummary ? p.rxSummary(32) : null;
      const dg = p.diag;
      const out = { ...r, driver: p.driver, rxfix: dg.rxFix, rxCallback: dg.rxCallback, rxPolled: dg.rxPolled, rxLimitHits: dg.rxLimitHits, ms: el, capture: cap };
      out.verdict = verdictRx(r, cap);
      if (p.rxLines) for (const l of p.rxLines({ hex: 96, reads: 16 })) log("diag rxtest " + l);
      log(`diag rxtest verdict [${p.driver}${dg.rxFix >= 0 ? " rxfix=" + dg.rxFix : ""}]: ${out.verdict}`);
      finish(a, out);
    });
    return { ok: true, kind: "rxtest", ...info, expectBytes: n * tokLen, senderCommand: cmd };
  }

  // ---- /loopback ----
  function loopback(q) {
    const g = guard(); if (g) return g;
    const internal = q.internal === "1", n = clamp(int(q.n, 64), 1, 120);
    let p;
    try { p = openFor(q, { callbacks: q.callbacks !== "0", rxPollMs: 0 }); } catch (e) { return { error: `open: ${errText(e)}` }; }
    const baud = p.baud;
    const info = { port: p.portNo, tx: p.tx, rx: p.rx, baud, internal, n, driver: p.driver, route: p.route, uartclk: int(q.uartclk, env.defaults.uartclk | 0), txoe: int(q.txoe, (env.defaults.txoe === undefined || env.defaults.txoe === null) ? 1 : env.defaults.txoe) };
    const a = begin("loopback", info, () => { try { p.loop(false); } catch (e) {} env.closePort(); });
    gotN = 0; gotOver = 0;
    p.loop(internal);
    p.onRaw = (bytes, k) => {            // fixed buffer: count what does not fit instead of growing
      for (let i = 0; i < k; i++) { if (gotN < GOT) got[gotN++] = bytes[i]; else gotOver++; }
    };
    p.poll();                              // flush anything stale (bounded)
    gotN = 0; gotOver = 0;
    for (let i = 0; i < n; i++) pattern[i] = (i * 7 + 0x31) & 0xff;
    const regsStart = portRegs(p);
    if (regsStart) log("diag loopback start: " + regsLine(regsStart));
    const before = { tx: p.txCount(), rx: p.rxCount() };
    const wrote = p.writeRaw(pattern.subarray(0, n)) ? n : 0;
    const after = { tx: p.txCount(), rx: p.rxCount() };
    let edges = null;
    if (native) {
      const win = Math.min(40000, Math.ceil(n * 10 * 1e6 / baud) + 1500);
      env.UartDiag.edges(p.portNo, p.tx, win, edgeBytes);
      edges = { windowUs: win, txdSignal: edgeWords[0], txPad: edgeWords[1], rxdSignal: edgeWords[2], samples: edgeWords[3] };
    }
    log(`diag loopback: wrote ${wrote}/${n} B at ${baud} baud on UART${p.portNo} (tx GPIO${p.tx} rx GPIO${p.rx}, ${internal ? "INTERNAL loopback" : "external jumper GPIO" + p.tx + " to GPIO" + p.rx}); txFifo ${before.tx}->${after.tx}${edges ? " edges txd=" + edges.txdSignal + " pad=" + edges.txPad + " rxd=" + edges.rxdSignal : ""}`);
    const txMs = n * 10000 / baud;
    const snaps = [];
    const marks = [txMs / 2, txMs + 20, txMs + 100, txMs + 300];
    const t0 = now();
    marks.forEach((m, i) => later(a, Math.ceil(m), () => {
      p.poll();
      snaps.push({ ms: now() - t0, txFifo: p.txCount(), rxFifo: p.rxCount(), got: gotN });
      if (i < marks.length - 1) return;
      let match = gotN === n && gotOver === 0, bad = -1;
      for (let k = 0; k < Math.min(gotN, n); k++) if (got[k] !== pattern[k]) { bad = k; match = false; break; }
      const regsEnd = portRegs(p);
      if (regsEnd) log("diag loopback end: " + regsLine(regsEnd));
      const dg = p.diag;
      const result = { wrote, read: gotN, overflow: gotOver, match, firstMismatch: bad, snaps, edges, txFifoStart: before.tx, txFifoAfterWrite: after.tx,
        viaCallback: dg.rxCallback, viaPoll: dg.rxPolled, rxLimitHits: dg.rxLimitHits, onWritable: dg.onWritable,
        hw: regsEnd ? hwSummary(regsEnd) : null,
        verdict: verdictLoopback({ internal, wrote, n, got: gotN, match, edges, snaps, dg, regs: regsEnd }) };
      finish(a, result);
    }));
    return { ok: true, kind: "loopback", ...info, expectMs: Math.ceil(txMs + 300) };
  }

  // ---- /fifoprobe ----
  function pokeStats(port, mode) {
    env.UartDiag.poke(port, mode, 4, 20000, pokeBytes);
    return { afterWrite: pokeWords[0], max: pokeWords[1], txdEdges: pokeWords[2], end: pokeWords[3], samples: pokeWords[4], rxEnd: pokeWords[5] };
  }

  function fifoprobe(q) {
    const g = guard(); if (g) return g;
    let p;
    try { p = openFor(q, { callbacks: false, rxPollMs: 0 }); } catch (e) { return { error: `open: ${errText(e)}` }; }
    const baud = p.baud;
    const info = { port: p.portNo, baud, driver: p.driver, route: p.route, uartclk: int(q.uartclk, env.defaults.uartclk | 0), txoe: int(q.txoe, (env.defaults.txoe === undefined || env.defaults.txoe === null) ? 1 : env.defaults.txoe) };
    const a = begin("fifoprobe", info, () => env.closePort());
    const regsBefore = portRegs(p);
    if (regsBefore) log("diag fifoprobe start: " + regsLine(regsBefore));
    const startTx = p.txCount();
    const othersBefore = native ? [env.UartDiag.txCount(0), env.UartDiag.txCount(1), env.UartDiag.txCount(2)] : null;
    let accepted = 0, refused = false, txFirst = -1, poke = null, pokeMs = 0, othersAfter = null;
    const tW = now();
    if (p.writeRaw(chunk8)) { accepted = 8; txFirst = p.txCount(); } else refused = true;
    if (native) othersAfter = [env.UartDiag.txCount(0), env.UartDiag.txCount(1), env.UartDiag.txCount(2)];
    const firstWriteMs = now() - tW;
    if (native && txFirst === 0) {        // 8 bytes accepted but the FIFO counter shows 0: where do they go?
      const tP = now();
      poke = { ahb: pokeStats(p.portNo, 0), apb: pokeStats(p.portNo, 1) };
      pokeMs = now() - tP;
      log(`diag fifoprobe: poke 4 bytes by AHB address ${JSON.stringify(poke.ahb)}; by APB address ${JSON.stringify(poke.apb)} (poke took ${pokeMs} ms)`);
    }
    const tW2 = now();
    for (let i = 1; i < 40 && !refused; i++) { if (p.writeRaw(chunk8)) accepted += 8; else refused = true; }
    const writeMs = firstWriteMs + (now() - tW2);   // JS write loops only; does not include the poke busy-waits
    const filledTx = p.txCount();
    const expectMs = Math.round(accepted * 10000 / baud);
    const neverFilled = native && !(txFirst > 0);
    log(`diag fifoprobe: UART${p.portNo} baud ${baud}: accepted ${accepted} B${refused ? ' before "output full"' : " (never refused)"} in ${writeMs} ms (poke ${pokeMs} ms not included); txFifo ${startTx} -> first chunk ${txFirst} -> end ${filledTx}; if the line works it drains in ~${expectMs} ms` +
      (othersAfter ? `; other UART txFifo before ${othersBefore} after first write ${othersAfter}` : ""));
    const t0 = now();
    const samples = [];
    let drainedAt = -1, tick = 0;
    every(a, 5, () => {
      const el = now() - t0, c = p.txCount();
      if (tick++ % 8 === 0 || (c === 0 && drainedAt < 0)) { if (samples.length < 12) samples.push({ ms: el, txFifo: c }); }
      if (c === 0 && drainedAt < 0 && native && !neverFilled) drainedAt = el;
      const limit = Math.max(1500, expectMs * 3 + 300);
      if (drainedAt >= 0 || el > limit) {
        let roomReturned = false;
        try { roomReturned = p.writeRaw(chunk8); } catch (e) {}
        const regsAfter = portRegs(p);
        if (regsAfter) log("diag fifoprobe end: " + regsLine(regsAfter));
        const r = { accepted, refused, writeMs, pokeMs, expectedDrainMs: expectMs, drainedAtMs: drainedAt, txFifoStart: startTx, txFifoFirstChunk: txFirst, txFifoEnd: filledTx,
          samples, roomReturned, poke, othersBefore, othersAfter, hwBefore: regsBefore ? hwSummary(regsBefore) : null, hwAfter: regsAfter ? hwSummary(regsAfter) : null };
        r.verdict = verdictFifo({ accepted, refused, expectMs, drainedAt, txFirst, filledTx, roomReturned, native, poke, baud, writeMs, othersBefore, othersAfter,
          last: samples.length ? samples[samples.length - 1].txFifo : -1, regs: regsAfter || regsBefore });
        finish(a, r);
      }
    });
    return { ok: true, kind: "fifoprobe", ...info, accepted, txFifoFirstChunk: txFirst, expectedDrainMs: expectMs };
  }

  const H = {
    square: handler("square", square), pinread: handler("pinread", pinread), loopback: handler("loopback", loopback),
    fifoprobe: handler("fifoprobe", fifoprobe), regs: handler("regs", regs), uartclk: handler("uartclk", uartclk),
    uartregs: handler("uartregs", uartregs), rxtest: handler("rxtest", rxtest),
  };
  return {
    ...H, snapshotLine, stop: () => { try { return stop(); } catch (e) { return false; } },
    get active() { return act ? act.kind : ""; },
    status() {
      return { active: act ? { kind: act.kind, ...act.info } : null, last, native };
    },
  };
}

/** what UART<port>'s clock / reset bits say, as a sentence ("" when they look fine) */
function clockProblem(r) {
  if (!r) return "";
  if (!r.clockEnabled) return `the UART bus clock bit is OFF (DPORT_PERIP_CLK_EN=${r.hex.clkEn}): FIFO writes are lost`;
  if (r.resetAsserted) return `the UART is held in RESET (DPORT_PERIP_RST_EN=${r.hex.rstEn})`;
  if (!r.uartMemClockEnabled) return `the shared UART FIFO memory clock bit is OFF (DPORT_PERIP_CLK_EN=${r.hex.clkEn})`;
  return "";
}

export function verdictLoopback(r) {
  const e = r.edges, cp = clockProblem(r.regs);
  if (r.wrote === 0) return "write refused: TX FIFO did not accept the pattern";
  if (r.match) {
    return r.internal
      ? "UART internal loopback OK: clock, FIFO, baud and the TX/RX state machines work. Next: run without internal=1 (jumper) to test the pins."
      : "external loopback OK: GPIO TX -> GPIO RX through the UART works at this baud. The ESP32 pins and UART are fine; look at the FTDI side (cable pins, adapter, tio device)." +
        (r.dg.rxCallback === 0 ? " (bytes arrived only via polling: the UART interrupt does not reach JS)" : "");
  }
  if (r.got > 0) return `received ${r.got} of ${r.n} bytes, data differs: baud mismatch, noise or a floating line`;
  if (cp) return `nothing received; ${cp}. Try uartclk=1`;
  if (e) {
    if (e.txdSignal === 0) return "UART TXD signal never toggled: the transmitter is not sending (check clock/reset/baud in the regs: lines)";
    if (r.internal) return "TXD toggles but the internal loopback received nothing: UART RX path / loopback bit not working";
    if (e.txPad === 0) {
      const pad = r.regs && r.regs.txPad;
      const oe = pad && pad.oenSel && !pad.gpioEnBit ? " GPIO_FUNCn_OEN_SEL=1 so OE comes from GPIO_ENABLE, and that bit is 0 (pad driver off). This is the IDF 6.1 gpio_hal_iomux_out gap; v80 sets oen_sel=0 by default." : "";
      return "UART TXD toggles but the GPIO pad does not follow: pin routing problem." + oe + " Try route=matrix (&route=matrix) or another port (port=1)";
    }
    if (e.rxdSignal === 0) return "the TX pad toggles but the UART RXD signal does not: jumper missing / wrong pin / RX pad not connected";
    return "edges seen on RXD but no bytes received: baud / framing";
  }
  return "nothing received (build without native diagnostics: cannot tell pin from UART)";
}

export function verdictFifo(r) {
  if (r.accepted === 0) return "nothing accepted: TX FIFO already full or write failed";
  if (r.native) {
    const cp = clockProblem(r.regs);
    if (r.txFirst === 0) {
      // 8 bytes were accepted at a baud where they need ~8 ms, yet the hardware counter reads 0
      const pk = r.poke;
      let why;
      if (cp) why = cp;
      else if (pk && pk.apb.afterWrite > 0 && pk.ahb.afterWrite === 0) why = "writes by the APB FIFO address land, by the AHB address (used by the HAL and Moddable) do not";
      else if (pk && pk.ahb.afterWrite === 0 && pk.ahb.txdEdges > 0) why = `bytes are transmitted at once (TXD toggles, FIFO count 0): the baud divider is wrong (baud~${r.regs ? r.regs.baudEstimate : "?"} for ${r.baud})`;
      else if (pk && pk.ahb.afterWrite === 0 && pk.apb.afterWrite === 0) why = "FIFO writes (both addresses) land nowhere and the clock / reset bits look fine: the UART block does not respond (power / memory / wrong peripheral)";
      else if (pk && (pk.ahb.afterWrite > 0 || pk.apb.afterWrite > 0)) {
        const other = r.othersAfter && r.othersBefore && r.othersAfter.some((v, i) => i !== (r.regs ? r.regs.port : 2) && v > r.othersBefore[i])
          ? ` the first JS write grew UART${r.othersAfter.findIndex((v, i) => v > (r.othersBefore[i] || 0))}'s FIFO (${r.othersBefore} -> ${r.othersAfter}), not UART${r.regs ? r.regs.port : 2}'s`
          : " the JS / Moddable write did not land in this UART's FIFO (poke uses the same AHB address as xs_serial_write, so this is unexpected)";
        const oe = r.regs && r.regs.txPad && r.regs.txPad.oenSel && !r.regs.txPad.gpioEnBit
          ? " Separately, the pad driver is off: OEN_SEL=1 (OE from GPIO_ENABLE) and the ENABLE bit is 0."
          : "";
        why = `direct FIFO poke works (AHB afterWrite=${pk.ahb.afterWrite}, ${pk.ahb.txdEdges} TXD edges, APB the same) so the UART transmitter and the baud divider are fine; ${other}. The write timer is the JS loop, not a drain time (and must not include the poke busy-waits). drainedAt is not meaningful when the FIFO never held the written bytes.${oe}`;
      }
      else why = "cause not determined";
      return `accepted ${r.accepted} B but the FIFO counter read 0 right after the first 8-byte write (it should be ~7-8 at ${r.baud} baud): ${why}` + (cp ? ". Try /uartclk then /uarttest?uartclk=1." : "");
    }
    if (!r.refused && r.accepted >= 128) return `never refused ${r.accepted} B and the FIFO counter stays low${r.filledTx > 0 ? " (" + r.filledTx + ")" : ""}`;
    if (r.drainedAt < 0) return `FIFO never drained (txFifo stayed ${r.last}): the UART transmitter is not running (clock / reset / baud?)${cp ? "; " + cp : ""}`;
    const ratio = r.expectMs > 0 ? r.drainedAt / r.expectMs : 0;
    return `FIFO drained in ${r.drainedAt} ms, expected ~${r.expectMs} ms (ratio ${ratio.toFixed(2)}): the transmitter runs${ratio > 0.8 && ratio < 1.4 ? " at the right baud" : " but at an unexpected rate"}. If the FTDI still sees nothing, the pin / wire is the problem (/square, /loopback).`;
  }
  return r.roomReturned
    ? "room returned after waiting: the transmitter drains the FIFO (inferred without registers)"
    : "no room after waiting: the transmitter does not drain";
}

/*
 * The serial port side of es6-cb/uart-stream.js: open the ECMA-419 Serial, forward onWritable /
 * onReadable, and write ring bytes without allocating.
 *   ESP32: write() accepts any byte view, so whole aligned 32-byte cells go out as views made once over the
 *          ring (zero copy); shorter pieces (paced mode, the end of the file) are copied into a scratch
 *          array with one view per length, made on first use. read(buffer) fills a reused array.
 *   lin (host test with a pty): write() and read() only take/give ArrayBuffers, so pieces are copied into
 *          one ArrayBuffer per length (made on first use); read() allocates (host only).
 *
 * The Moddable ESP32 driver (serial.c) enables the TX-empty interrupt in the constructor but never sets
 * txInterruptEnabled, and xs_serial_write re-enables that interrupt only after a successful write (it
 * throws "output full" before that). onWritable is delivered only if the ISR fired, so the first
 * callback may never come and a thrown "output full" would leave the interrupt off forever. This module
 * therefore does not wait for onWritable to attempt a write (uart-stream.js also kicks every 8 ms),
 * swallows only "output full" / "would overflow", and counts any other exception.
 *
 * v83: the IDF write path must not throw. idfWrite returns a partial count (0 if the TX ring is
 * full); tryWrite / write() return that count so the pump can keep the unsent remainder and retry
 * on the kick. The Moddable driver still throws "output full" and is still caught here.
 *
 * v78: the receive side is also polled (rxPollMs, default 5 ms; serial.read() reads the FIFO directly), so
 * paced mode works even if the UART interrupt never reaches JS. Options for the "silent UART" hunt:
 *   port    0..2  (default 2: GPIO17 = TX, GPIO16 = RX; UART1 or UART0 go through the GPIO matrix)
 *   driver  "idf" (default, ESP-IDF uart driver via uartdiag-native.c; vendor-supported. Stock
 *            moddable cannot transmit on UART2 under IDF 6.1/5.4: UART_NUM_MAX is an enum, so the
 *            serial.c `#if UART_NUM_MAX > 2` test is false and port 2 aliases UART1 — see README v84) |
 *            "moddable" (ECMA-419 serial.c, selectable) |
 *            "moddablefix" (same driver with the UART2 branch fixed, serial-fixed-native.c)
 *   route   "iomux" (default, whatever uart_set_pin chose) | "matrix" (force the GPIO matrix after open)
 *   callbacks false = no onWritable / onReadable at all (no interrupt involved; polling only)
 *   uartclk 0 (default) | 1 = also force the UART bus + FIFO-memory clock on and the reset off, before and
 *           after the port is opened | 2 = as 1 and pulse the port's reset before opening (v79 test of
 *           "UART2 is gated / in reset after Moddable's constructor"; UartDiag.clock)
 *   txoe    1 (default, v80) = after open, clear the TX pin's OEN_SEL and set GPIO_ENABLE, so the pad is
 *           actually driven. IDF 6.1's gpio_hal_iomux_out no longer does this (older gpio_ll_iomux_out set
 *           oen_sel=0). 0 = leave the pin as uart_set_pin / the matrix route left it (diagnosis).
 *
 * Every read loop is bounded (MAX_DRAIN bytes per call) and every callback / timer body is wrapped in
 * try/catch: an exception in a timer or serial callback aborts XS and resets the board (v78 did).
 */
import Serial from "embedded:io/serial";
import SerialFixed from "serial-fixed";
import Timer from "timer";
import UartDiag from "uartdiag";
import { CELL } from "es6-cb/gcode-ring";
import { makeRxGate, makeRxCapture, makeRxLoop, flushRx, mismatchLine, conf1Decode, rxInfoDecode, rxAvailFixed, MAX_DRAIN } from "rx-drain";

export function errorText(e) {
  if (e == null) return "";
  if (typeof e === "string") return e;
  if (e.message) return String(e.message);
  return String(e);
}
export function isOutputFull(e) {
  const s = errorText(e);
  return s.indexOf("output full") >= 0 || s.indexOf("would overflow") >= 0;
}

function idfSerial(port, tx, rx, baud) {
  const err = UartDiag.idfOpen(port, tx, rx, baud);
  if (err !== 0) throw new Error("uart_driver_install failed: esp_err " + err);
  return {
    write(view) { return UartDiag.idfWrite(port, view); }, // bytes accepted; 0 if full; does not throw
    read(buf) { return UartDiag.idfRead(port, buf); },
    close() { UartDiag.idfClose(port); },
  };
}

/**
 * @param {{baud: number, device?: string, port?: number, transmit?: number, receive?: number, driver?: string, route?: string, callbacks?: boolean, rxPollMs?: number, uartclk?: number, txoe?: number}} o
 * @returns {{attach(ring, stream): void, write(pos, k): boolean, writeRaw(data): boolean, close(): void, baud: number, diag: object}}
 */
export function openSerial(o) {
  const lin = !!o.device;
  let stream = null, ring = null, known = 0, onRaw = null;
  let cells = null, scratch = new Uint8Array(Math.max(CELL, 128)), parts = [];
  const rx = new Uint8Array(64);
  const portNo = o.port ?? 2, tx = o.transmit ?? 17, rxPin = o.receive ?? 16;
  const driver = lin ? "pty" : (o.driver || "idf"), route = o.route || "iomux";
  const callbacks = o.callbacks !== false;
  const diag = { onWritable: 0, lastWritable: 0, writes: 0, refused: 0, writeErrors: 0, lastError: "", loggedError: false,
    rxCallback: 0, rxPolled: 0, rxNested: 0, rxLimitHits: 0, callbackErrors: 0,
    wrInDrain: 0, wrInWrite: 0, wrInDrainWrite: 0, wrIdle: 0, wrTxEmpty: 0, wrTxRoom: 0, wrLastTxFifo: -1,
    writesInDrain: 0, refusedInDrain: 0,
    port: portNo, driver, route, uartclk: o.uartclk | 0, txoe: (o.txoe === undefined || o.txoe === null) ? 1 : (o.txoe | 0), clock: null, txOe: null };
  const clockBuf = new Uint8Array(24), txoeBuf = new Uint8Array(16);
  const txoeOn = (o.txoe === undefined || o.txoe === null) ? 1 : (o.txoe | 0);
  function applyClock(pulse) {
    if (!(o.uartclk > 0) || lin || !UartDiag.native) return;
    UartDiag.clock(portNo, pulse ? 1 : 0, clockBuf);
    const w = new Uint32Array(clockBuf.buffer);
    diag.clock = { clkEnBefore: w[0], rstEnBefore: w[1], memConfBefore: w[2], clkEnAfter: w[3], rstEnAfter: w[4], memConfAfter: w[5] };
  }
  const report = (s) => { try { trace(s + "\n"); } catch (e) {} };
  // v85: receive capture and the gate that decides whether serial.read is called. v87: moddable and moddablefix use the pointer
  // based count by default (rxfix=1); rxfix=0 is the explicit diagnostic that gates on UART_STATUS.rxfifo_cnt only (it strands
  // bytes when the count lags the pointers); idf: always read (its ISR owns the FIFO).
  const rxFix = (o.rxfix === undefined || o.rxfix === null) ? 1 : (o.rxfix | 0);
  diag.rxFix = driver === "idf" ? -1 : rxFix;
  let flushInfo = null;
  const cap = makeRxCapture(256, 64), drainInfo = { limitHits: 0 };
  const hwRx = !lin && UartDiag.native && driver !== "idf";
  const getRxInfo = hwRx ? () => UartDiag.rxInfo(portNo) : null;
  const gate = makeRxGate(driver, rxFix, getRxInfo, hwRx ? () => UartDiag.rxCount(portNo) : null);
  let inDrain = 0, inWrite = 0;
  const rxCounts = { get callback() { return diag.rxCallback; }, set callback(v) { diag.rxCallback = v; },
    get polled() { return diag.rxPolled; }, set polled(v) { diag.rxPolled = v; },
    get nested() { return diag.rxNested; }, set nested(v) { diag.rxNested = v; } };

  function tryWrite(view) {
    try {
      const wanted = view.byteLength;
      const got = serial.write(lin ? view.buffer : view);
      // IDF: write returns a byte count (0..wanted). Moddable / pty: write returns
      // undefined after a full send, or throws "output full".
      if (typeof got === "number") {
        if (got > 0) { diag.writes++; if (inDrain) diag.writesInDrain++; return got > wanted ? wanted : got; }
        diag.refused++; if (inDrain) diag.refusedInDrain++;
        known = 0;
        return 0;
      }
      diag.writes++; if (inDrain) diag.writesInDrain++;
      return wanted;
    } catch (e) {
      const msg = errorText(e);
      if (isOutputFull(e)) { diag.refused++; if (inDrain) diag.refusedInDrain++; known = 0; return 0; }
      diag.writeErrors++;
      diag.lastError = msg;
      known = 0;
      if (!diag.loggedError) {
        diag.loggedError = true;
        report("serial write error: " + msg);
      }
      return 0;
    }
  }

  function deliver(bytes, n) {
    if (stream) stream.readable(bytes, n);
    if (onRaw) onRaw(bytes, n);
  }
  function noteWritable(count) {
    known = count;
    diag.onWritable++;
    diag.lastWritable = count;
    const tf = (!lin && UartDiag.native) ? UartDiag.txCount(portNo) : -1;
    diag.wrLastTxFifo = tf;
    if (tf === 0) diag.wrTxEmpty++;
    else if (tf > 0) diag.wrTxRoom++;
    if (inDrain && inWrite) diag.wrInDrainWrite++;
    else if (inDrain) diag.wrInDrain++;
    else if (inWrite) diag.wrInWrite++;
    else diag.wrIdle++;
  }
  const loopOpts = { get serial() { return serial; }, driver, getHwRxCount: gate, buf: rx, max: MAX_DRAIN,
    info: drainInfo, capture: cap, getRxInfo, counts: rxCounts,
    deliver: (bytes, n) => { inDrain++; try { deliver(bytes, n); } finally { inDrain--; } } };
  const rxLoop = makeRxLoop(loopOpts);
  /** read everything the port has (callback path or poll path); returns the byte count. source: "callback" | "poll" */
  function drainRx(source) {
    if (lin) {
      if (rxLoop.busy) { diag.rxNested++; return 0; }
      const ab = serial.read();
      if (!ab) return 0;
      const u = new Uint8Array(ab), n = u.length;
      cap.read(u, n, 0, -1, -1);
      if (source === "callback") diag.rxCallback += n; else diag.rxPolled += n;
      inDrain++;
      try { deliver(u, n); } finally { inDrain--; }
      return n;
    }
    drainInfo.limitHits = 0;
    const n = rxLoop.drain(source || "poll");
    diag.rxLimitHits += drainInfo.limitHits;
    return n;
  }
  /** discard what a previous run left in the receive FIFO (pointer based, bounded); not counted in the capture or the counters */
  function flushLeftover() {
    if (rxLoop.busy) return null;
    if (lin) {
      let discarded = 0, reads = 0;
      for (; reads < 32;) { const ab = serial.read(); reads++; if (!ab || !ab.byteLength) break; discarded += ab.byteLength; }
      return (flushInfo = { discarded, reads, staleCnt: 0, residual: 0, before: null, after: null });
    }
    return (flushInfo = flushRx(serial, { driver, buf: rx, getRxInfo }));
  }
  function guarded(fn) {            // callbacks must not throw: that aborts XS
    return function (a) {
      try { return fn.call(this, a); }
      catch (e) {
        diag.callbackErrors++;
        diag.lastError = errorText(e);
        if (!diag.loggedError) { diag.loggedError = true; report("serial callback error: " + diag.lastError); }
      }
    };
  }

  const opts = { baud: o.baud, format: "buffer" };
  if (callbacks) {
    opts.onWritable = guarded(function (count) {
      noteWritable(count);
      if (stream) stream.writable(count);
    });
    opts.onReadable = guarded(function () { drainRx("callback"); });
  }
  if (lin) opts.device = o.device;
  else { opts.port = portNo; opts.transmit = tx; opts.receive = rxPin; }
  if (o.uartclk > 0 && !lin && UartDiag.native) applyClock(o.uartclk > 1);
  if (driver === "moddablefix" && !lin && UartDiag.native) UartDiag.rxMode(rxFix);
  const serial = driver === "idf" ? idfSerial(portNo, tx, rxPin, o.baud) : driver === "moddablefix" ? new SerialFixed(opts) : new Serial(opts);
  if (o.uartclk > 0 && !lin && UartDiag.native) applyClock(false);
  if (!lin && route === "matrix") UartDiag.route(portNo, tx, rxPin, 1);
  if (txoeOn && !lin && UartDiag.native) {
    UartDiag.txoe(portNo, tx, txoeBuf);
    const w = new Uint32Array(txoeBuf.buffer);
    diag.txOe = { outSelBefore: w[0], gpioEnBefore: w[1], outSelAfter: w[2], gpioEnAfter: w[3] };
  }
  const pollMs = lin ? 0 : (o.rxPollMs ?? 5);
  let pollTimer = null;
  if (pollMs > 0 || driver === "idf") pollTimer = Timer.repeat(guarded(() => { drainRx("poll"); }), pollMs > 0 ? pollMs : 5);

  function part(k) {                     // view of length k over the scratch (ESP32) / ArrayBuffer (lin)
    let v = parts[k];
    if (v === undefined) v = parts[k] = lin ? new Uint8Array(new ArrayBuffer(k)) : new Uint8Array(scratch.buffer, 0, k);
    return v;
  }
  return {
    baud: o.baud, portNo, tx, rx: rxPin, driver, route,
    diag,
    /** read what is in the receive FIFO now (also used when no interrupt callback arrives); returns bytes */
    poll() { return drainRx("poll"); },
    loop(on) { if (UartDiag.native && !lin) UartDiag.loop(portNo, !!on); },
    txCount() { return UartDiag.native && !lin ? UartDiag.txCount(portNo) : -1; },
    rxCount() {
      if (!UartDiag.native || lin) return -1;
      // IDF: report the driver ring, not the hardware FIFO the ISR has already drained
      return driver === "idf" ? UartDiag.idfRxCount(portNo) : UartDiag.rxCount(portNo);
    },
    regs(out) { return UartDiag.native && !lin ? UartDiag.regs(portNo, tx, rxPin, out) : false; },
    /** v85: receive capture (first 256 B, last 64 B, per-read facts); reset when a stream attaches or a test starts */
    rxReset() { cap.reset(); },
    /** v87: live receive FIFO state {cnt, rd, wr, avail (by the pointers), offset (avail - cnt)}, or null (idf / host) */
    rxState() {
      if (lin || !UartDiag.native || driver === "idf") return null;
      const w = UartDiag.rxInfo(portNo);
      if (w < 0) return null;
      const i = rxInfoDecode(w), avail = rxAvailFixed(i.cnt, i.rd, i.wr);
      return { cnt: i.cnt, rd: i.rd, wr: i.wr, avail, offset: avail - i.cnt };
    },
    /** v87: UART_CONF1 receive thresholds {full, tout, toutEn} (what makes onReadable fire), or null */
    rxConf() {
      if (lin || !UartDiag.native || driver === "idf") return null;
      const w = UartDiag.rxConf(portNo);
      return w === -1 ? null : conf1Decode(w);
    },
    /** v87: what the last attach() threw away from the receive FIFO ({discarded, reads, ...}) */
    get rxFlush() { return flushInfo; },
    /** v87: throw away what is in the receive FIFO now (by the pointers); not counted as received */
    rxFlushNow() { return flushLeftover(); },
    mismatchLine() { return mismatchLine(cap.c); },
    rxSummary(head) {
      const s = cap.summary(head);
      s.fifo = this.rxState(); s.conf = this.rxConf(); s.flush = flushInfo;
      s.rxFix = diag.rxFix; s.limitHits = diag.rxLimitHits;
      s.rxCallback = diag.rxCallback; s.rxPolled = diag.rxPolled; s.rxNested = diag.rxNested;
      s.sum = diag.rxCallback + diag.rxPolled; s.match = s.sum === s.total;
      return s;
    },
    wrLine() {
      const d = diag;
      return `onWritable ${d.onWritable} last=${d.lastWritable} idle=${d.wrIdle} inDrain=${d.wrInDrain} inWrite=${d.wrInWrite} inDrainWrite=${d.wrInDrainWrite}` +
        ` txEmpty=${d.wrTxEmpty} txRoom=${d.wrTxRoom} lastTxFifo=${d.wrLastTxFifo} writesInDrain=${d.writesInDrain} refusedInDrain=${d.refusedInDrain}`;
    },
    rxLines(opts) { return cap.lines(driver + (driver !== "idf" ? " rxfix=" + rxFix : ""), opts); },
    get rxDumped() { return cap.dumped; },
    set rxDumped(v) { cap.dumped = v; },
    get rxTotal() { return cap.c.total; },
    set onRaw(fn) { onRaw = fn; },
    get onRaw() { return onRaw; },
    /** use this port for a stream (ring = its gcodeRing); hands over what the port last said it can take */
    attach(r, s) {
      if (ring !== r) {
        ring = r; cells = [];
        if (!lin) for (let i = 0; i < r.R / CELL; i++) cells.push(new Uint8Array(r.buf.buffer, i * CELL, CELL));
      }
      stream = null;
      flushLeftover();      // before the stream can see them: a stray "k\n" from the previous run is not an ack
      stream = s;
      cap.reset();
      diag.onWritable = 0; diag.lastWritable = known; diag.writes = 0; diag.refused = 0; diag.writeErrors = 0;
      diag.lastError = ""; diag.loggedError = false;
      diag.rxCallback = 0; diag.rxPolled = 0; diag.rxNested = 0; diag.rxLimitHits = 0; diag.callbackErrors = 0;
      diag.wrInDrain = 0; diag.wrInWrite = 0; diag.wrInDrainWrite = 0; diag.wrIdle = 0; diag.wrTxEmpty = 0; diag.wrTxRoom = 0; diag.wrLastTxFifo = -1;
      diag.writesInDrain = 0; diag.refusedInDrain = 0;
      if (s && known > 0) s.writable(known);
    },
    write(pos, k) {
      let v;
      if (!lin && k === CELL && pos % CELL === 0) v = cells[pos / CELL];
      else {
        v = part(k);
        const b = ring.buf;
        for (let i = 0; i < k; i++) v[i] = b[pos + i];
      }
      inWrite++;
      let n;
      try { n = tryWrite(v); } finally { inWrite--; }
      if (n > 0) { known -= n; if (known < 0) known = 0; }
      return n;
    },
    /** write a string (ASCII) or Uint8Array; used by /uarttest */
    writeRaw(data) {
      let v;
      if (typeof data === "string") {
        v = part(data.length);
        for (let i = 0; i < data.length; i++) v[i] = data.charCodeAt(i) & 0xff;
      } else {
        v = part(data.length);
        for (let i = 0; i < data.length; i++) v[i] = data[i];
      }
      inWrite++;
      try { return tryWrite(v) === v.byteLength; } finally { inWrite--; }
    },
    close() {
      stream = null; onRaw = null;
      if (pollTimer) { Timer.clear(pollTimer); pollTimer = null; }
      if (!lin && UartDiag.native) UartDiag.loop(portNo, false);
      serial.close();
    },
  };
}

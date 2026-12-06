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
 *   driver  "moddable" (default, ECMA-419 serial.c; on IDF 6.1 port 2 is UART1, see README v84) |
 *            "moddablefix" (same driver with the UART2 branch fixed, serial-fixed-native.c) |
 *            "idf" (ESP-IDF uart driver via uartdiag-native.c)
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
import { drainRx as drainShared, makeRxGate, makeRxCapture } from "rx-drain";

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
  const driver = lin ? "pty" : (o.driver || "moddable"), route = o.route || "iomux";
  const callbacks = o.callbacks !== false;
  const diag = { onWritable: 0, lastWritable: 0, writes: 0, refused: 0, writeErrors: 0, lastError: "", loggedError: false,
    rxCallback: 0, rxPolled: 0, rxLimitHits: 0, callbackErrors: 0, port: portNo, driver, route, uartclk: o.uartclk | 0, txoe: (o.txoe === undefined || o.txoe === null) ? 1 : (o.txoe | 0), clock: null, txOe: null };
  const clockBuf = new Uint8Array(24), txoeBuf = new Uint8Array(16);
  const txoeOn = (o.txoe === undefined || o.txoe === null) ? 1 : (o.txoe | 0);
  function applyClock(pulse) {
    if (!(o.uartclk > 0) || lin || !UartDiag.native) return;
    UartDiag.clock(portNo, pulse ? 1 : 0, clockBuf);
    const w = new Uint32Array(clockBuf.buffer);
    diag.clock = { clkEnBefore: w[0], rstEnBefore: w[1], memConfBefore: w[2], clkEnAfter: w[3], rstEnAfter: w[4], memConfAfter: w[5] };
  }
  const report = (s) => { try { trace(s + "\n"); } catch (e) {} };
  // v85: receive capture and the gate that decides whether serial.read is called. moddable (stock): UART_STATUS.rxfifo_cnt (as before);
  // moddablefix: the pointer based count (rxfix=1, default) or rxfifo_cnt (rxfix=0, the v84 behaviour); idf: always read (its ISR owns the FIFO).
  const rxFix = (o.rxfix === undefined || o.rxfix === null) ? 1 : (o.rxfix | 0);
  diag.rxFix = driver === "moddablefix" ? rxFix : -1;
  const cap = makeRxCapture(256, 64), drainInfo = { limitHits: 0 };
  const hwRx = !lin && UartDiag.native && driver !== "idf";
  const getRxInfo = hwRx ? () => UartDiag.rxInfo(portNo) : null;
  const gate = makeRxGate(driver, rxFix, getRxInfo, hwRx ? () => UartDiag.rxCount(portNo) : null);

  function tryWrite(view) {
    try {
      const wanted = view.byteLength;
      const got = serial.write(lin ? view.buffer : view);
      // IDF: write returns a byte count (0..wanted). Moddable / pty: write returns
      // undefined after a full send, or throws "output full".
      if (typeof got === "number") {
        if (got > 0) { diag.writes++; return got > wanted ? wanted : got; }
        diag.refused++;
        known = 0;
        return 0;
      }
      diag.writes++;
      return wanted;
    } catch (e) {
      const msg = errorText(e);
      if (isOutputFull(e)) { diag.refused++; known = 0; return 0; }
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
  /** read everything the port has (callback path or poll path); returns the byte count */
  function drainRx() {
    let total = 0;
    if (lin) {
      const ab = serial.read();
      if (ab) { const u = new Uint8Array(ab); total = u.length; cap.read(u, total, 0, -1, -1); deliver(u, u.length); }
      return total;
    }
    drainInfo.limitHits = 0;
    total = drainShared(serial, { driver, getHwRxCount: gate, buf: rx, deliver, info: drainInfo, capture: cap, getRxInfo });
    diag.rxLimitHits += drainInfo.limitHits;
    return total;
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
      known = count;
      diag.onWritable++;
      diag.lastWritable = count;
      if (stream) stream.writable(count);
    });
    opts.onReadable = guarded(function (count) { diag.rxCallback += drainRx(); });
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
  if (pollMs > 0 || driver === "idf") pollTimer = Timer.repeat(guarded(() => { diag.rxPolled += drainRx(); }), pollMs > 0 ? pollMs : 5);

  function part(k) {                     // view of length k over the scratch (ESP32) / ArrayBuffer (lin)
    let v = parts[k];
    if (v === undefined) v = parts[k] = lin ? new Uint8Array(new ArrayBuffer(k)) : new Uint8Array(scratch.buffer, 0, k);
    return v;
  }
  return {
    baud: o.baud, portNo, tx, rx: rxPin, driver, route,
    diag,
    /** read what is in the receive FIFO now (also used when no interrupt callback arrives); returns bytes */
    poll() { const n = drainRx(); diag.rxPolled += n; return n; },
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
    rxSummary(head) { const s = cap.summary(head); s.rxFix = diag.rxFix; s.limitHits = diag.rxLimitHits; return s; },
    rxLines(opts) { return cap.lines(driver + (driver === "moddablefix" ? " rxfix=" + rxFix : ""), opts); },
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
      stream = s;
      cap.reset();
      diag.onWritable = 0; diag.lastWritable = known; diag.writes = 0; diag.refused = 0; diag.writeErrors = 0;
      diag.lastError = ""; diag.loggedError = false;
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
      const n = tryWrite(v);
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
      return tryWrite(v) === v.byteLength;
    },
    close() {
      stream = null; onRaw = null;
      if (pollTimer) { Timer.clear(pollTimer); pollTimer = null; }
      if (!lin && UartDiag.native) UartDiag.loop(portNo, false);
      serial.close();
    },
  };
}

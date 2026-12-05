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
 */
import Serial from "embedded:io/serial";
import { CELL } from "es6-cb/gcode-ring";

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

/**
 * @param {{baud: number, device?: string, port?: number, transmit?: number, receive?: number}} o
 * @returns {{attach(ring, stream): void, write(pos, k): boolean, writeRaw(data): boolean, close(): void, baud: number, diag: object}}
 */
export function openSerial(o) {
  const lin = !!o.device;
  let stream = null, ring = null, known = 0, onRaw = null;
  let cells = null, scratch = new Uint8Array(CELL), parts = [];
  const rx = new Uint8Array(64);
  const diag = { onWritable: 0, lastWritable: 0, writes: 0, refused: 0, writeErrors: 0, lastError: "", loggedError: false };
  const report = (s) => { try { trace(s + "\n"); } catch (e) {} };

  function tryWrite(view) {
    try {
      serial.write(lin ? view.buffer : view);
      diag.writes++;
      return true;
    } catch (e) {
      const msg = errorText(e);
      if (isOutputFull(e)) { diag.refused++; known = 0; return false; }
      diag.writeErrors++;
      diag.lastError = msg;
      known = 0;
      if (!diag.loggedError) {
        diag.loggedError = true;
        report("serial write error: " + msg);
      }
      return false;
    }
  }

  const opts = {
    baud: o.baud, format: "buffer",
    onWritable(count) {
      known = count;
      diag.onWritable++;
      diag.lastWritable = count;
      if (stream) stream.writable(count);
    },
    onReadable(count) {
      if (lin) {
        const ab = this.read();
        if (ab) {
          const u = new Uint8Array(ab);
          if (stream) stream.readable(u, u.length);
          if (onRaw) onRaw(u, u.length);
        }
        return;
      }
      for (;;) {
        const n = this.read(rx);
        if (!(n > 0)) break;
        if (stream) stream.readable(rx, n);
        if (onRaw) onRaw(rx, n);
      }
    },
  };
  if (lin) opts.device = o.device;
  else { opts.port = o.port ?? 2; opts.transmit = o.transmit ?? 17; opts.receive = o.receive ?? 16; }
  const serial = new Serial(opts);

  function part(k) {                     // view of length k over the scratch (ESP32) / ArrayBuffer (lin)
    let v = parts[k];
    if (v === undefined) v = parts[k] = lin ? new Uint8Array(new ArrayBuffer(k)) : new Uint8Array(scratch.buffer, 0, k);
    return v;
  }
  return {
    baud: o.baud,
    diag,
    set onRaw(fn) { onRaw = fn; },
    get onRaw() { return onRaw; },
    /** use this port for a stream (ring = its gcodeRing); hands over what the port last said it can take */
    attach(r, s) {
      if (ring !== r) {
        ring = r; cells = [];
        if (!lin) for (let i = 0; i < r.R / CELL; i++) cells.push(new Uint8Array(r.buf.buffer, i * CELL, CELL));
      }
      stream = s;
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
      const ok = tryWrite(v);
      if (ok) { known -= k; if (known < 0) known = 0; }
      return ok;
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
      return tryWrite(v);
    },
    close() { stream = null; onRaw = null; serial.close(); },
  };
}

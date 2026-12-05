/*
 * The serial port side of es6-cb/uart-stream.js: open the ECMA-419 Serial, forward onWritable /
 * onReadable, and write ring bytes without allocating.
 *   ESP32: write() accepts any byte view, so whole aligned 32-byte cells go out as views made once over the
 *          ring (zero copy); shorter pieces (paced mode, the end of the file) are copied into a scratch
 *          array with one view per length, made on first use. read(buffer) fills a reused array.
 *   lin (host test with a pty): write() and read() only take/give ArrayBuffers, so pieces are copied into
 *          one ArrayBuffer per length (made on first use); read() allocates (host only).
 * The transmit side keeps track of how many bytes the port said it can take (onWritable count) minus what
 * was written since, so a stream started later, or a producer that catches up after the callback, can still
 * write without waiting for another callback (on the ESP32 the callback only comes after a write).
 */
import Serial from "embedded:io/serial";
import { CELL } from "es6-cb/gcode-ring";

/**
 * @param {{baud: number, device?: string, port?: number, transmit?: number, receive?: number}} o
 * @returns {{attach(ring, stream): void, write(pos, k): boolean, close(): void, baud: number}}
 */
export function openSerial(o) {
  const lin = !!o.device;
  let stream = null, ring = null, known = 0;
  let cells = null, scratch = new Uint8Array(CELL), parts = [];
  const rx = new Uint8Array(64);
  const opts = {
    baud: o.baud, format: "buffer",
    onWritable(count) { known = count; if (stream) stream.writable(count); },
    onReadable(count) {
      if (lin) {
        const ab = this.read();
        if (ab && stream) { const u = new Uint8Array(ab); stream.readable(u, u.length); }
        return;
      }
      for (;;) {
        const n = this.read(rx);
        if (!(n > 0)) break;
        if (stream) stream.readable(rx, n);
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
    /** use this port for a stream (ring = its gcodeRing); hands over what the port last said it can take */
    attach(r, s) {
      if (ring !== r) {
        ring = r; cells = [];
        if (!lin) for (let i = 0; i < r.R / CELL; i++) cells.push(new Uint8Array(r.buf.buffer, i * CELL, CELL));
      }
      stream = s;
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
      try { serial.write(lin ? v.buffer : v); }
      catch { known = 0; return false; }    // "output full" / "would overflow": wait for onWritable
      known -= k; if (known < 0) known = 0;
      return true;
    },
    close() { stream = null; serial.close(); },
  };
}

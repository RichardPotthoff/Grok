/*
 * How drainRx decides whether to call serial.read, and how many bytes to ask for.
 * Kept in its own module so Node tests can import it without embedded:io/serial.
 *
 * The IDF uart driver (uart_driver_install) has its own ISR that moves bytes from the
 * hardware RX FIFO into a ring buffer. UART_STATUS.rxfifo_cnt is then almost always 0
 * even when uart_read_bytes / uart_get_buffered_data_len would return data. v80 gated
 * every native drain on rxfifo_cnt, so a paced stream on driver=idf sent a window of
 * lines, printer_sim replied "ok\n", and the ESP never counted the acks (rxPolled=0).
 *
 * The Moddable serial path reads the hardware FIFO directly; for that driver we still
 * trust only rxfifo_cnt (v79 read garbage when the RX pointers were stale).
 */
export const MAX_DRAIN = 512;

/**
 * @param {string} driver  "idf" | "moddable" | "pty" | ...
 * @param {number} hwRxCount  UART_STATUS.rxfifo_cnt, or < 0 if it is not available
 * @param {number} bufLen
 * @returns {number} bytes to request from serial.read, or 0 to skip this pass
 */
export function rxRequest(driver, hwRxCount, bufLen) {
  if (driver === "idf") return bufLen;          // ring may hold data even when the HW FIFO is empty
  if (hwRxCount > 0) return hwRxCount > bufLen ? bufLen : hwRxCount;
  if (hwRxCount < 0) return bufLen;             // no hardware counter (host / stub): try a read
  return 0;                                     // moddable: rxfifo_cnt is 0, do not read
}

/**
 * Drain a serial-like object. serial.read(buf) fills buf and returns the byte count.
 * getHwRxCount() returns STATUS.rxfifo_cnt, or a negative number if unknown.
 * deliver(buf, n) is called with the base buffer and the byte count (same as serial-io.js).
 * @returns {number} total bytes delivered; hits is set on info.limitHits when max is reached
 */
export function drainRx(serial, o) {
  const buf = o.buf, max = o.max ?? MAX_DRAIN, driver = o.driver;
  const getHw = o.getHwRxCount, deliver = o.deliver;
  const info = o.info || {};
  let total = 0;
  for (;;) {
    const hw = getHw ? getHw() : -1;
    const avail = rxRequest(driver, hw, buf.length);
    if (!(avail > 0)) break;
    const view = avail >= buf.length ? buf : new Uint8Array(buf.buffer, buf.byteOffset || 0, avail);
    const n = serial.read(view);
    if (!(n > 0)) break;
    total += n;
    if (deliver) deliver(buf, n);
    if (total >= max) { info.limitHits = (info.limitHits || 0) + 1; break; }
  }
  return total;
}

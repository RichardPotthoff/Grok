/*
 * ESP32 only: register-level UART / pin diagnostics and an alternative (ESP-IDF driver based) serial
 * transport, implemented in uartdiag-native.c. The Linux host build maps this module name to
 * host/uartdiag-stub.js (native = false). Nothing here is used unless a /diag URL, a config option
 * (uartDriver=idf, uartRoute=matrix) or the extra fields of /status ask for it.
 */
export default class UartDiag {
  /** fill out (Uint32Array, >= 20 entries) with UART<port> and pin registers; see REG in diag-tests.js */
  static regs(port, tx, rx, out) @ "xs_uartdiag_regs";
  /** bytes in the UART transmit / receive FIFO (hardware counters) */
  static txCount(port) @ "xs_uartdiag_txcount";
  static rxCount(port) @ "xs_uartdiag_rxcount";
  /** hardware loopback inside the UART (TX connected to RX, pins not needed) */
  static loop(port, on) @ "xs_uartdiag_loop";
  /** 0 = ESP-IDF default (IO_MUX direct when the pin is the default one), 1 = force the GPIO matrix, 2 = redo uart_set_pin */
  static route(port, tx, rx, mode) @ "xs_uartdiag_route";
  /** busy-poll for usec microseconds (max 50000) counting edges: out[0] = UART TXD signal, out[1] = TX pad level, out[2] = UART RXD signal, out[3] = samples */
  static edges(port, tx, usec, out) @ "xs_uartdiag_edges";
  /** ESP-IDF uart driver (ring buffers + its own ISR) instead of the Moddable Serial; returns 0 or an esp_err_t */
  static idfOpen(port, tx, rx, baud) @ "xs_uartdiag_idf_open";
  /** returns bytes accepted: buffer.byteLength, or 0 when it does not fit (the caller treats that as "output full") */
  static idfWrite(port, buffer) @ "xs_uartdiag_idf_write";
  /** read up to buffer.byteLength bytes without blocking; returns the count */
  static idfRead(port, buffer) @ "xs_uartdiag_idf_read";
  static idfClose(port) @ "xs_uartdiag_idf_close";
}
UartDiag.native = true;

/*
 * ESP32 only: register-level UART / pin diagnostics and an alternative (ESP-IDF driver based) serial
 * transport, implemented in uartdiag-native.c. The Linux host build maps this module name to
 * host/uartdiag-stub.js (native = false). Nothing here is used unless a /diag URL, a config option
 * (uartDriver=idf, uartRoute=matrix) or the extra fields of /status ask for it.
 */
export default class UartDiag {
  /**
   * fill out with UART<port> and pin registers as 20 little-endian 32-bit words (out is a Uint8Array of at least
   * 80 bytes: xsmc rejects Uint32Array); diag-tests.js reads it through a Uint32Array over the same buffer.
   */
  static regs(port, tx, rx, out) @ "xs_uartdiag_regs";
  /** bytes in the UART transmit / receive FIFO (hardware counters) */
  static txCount(port) @ "xs_uartdiag_txcount";
  static rxCount(port) @ "xs_uartdiag_rxcount";
  /** hardware loopback inside the UART (TX connected to RX, pins not needed) */
  static loop(port, on) @ "xs_uartdiag_loop";
  /** 0 = ESP-IDF default (IO_MUX direct when the pin is the default one), 1 = force the GPIO matrix, 2 = redo uart_set_pin */
  static route(port, tx, rx, mode) @ "xs_uartdiag_route";
  /** after the port is open: clear OEN_SEL / OEN_INV on the TX pin and set GPIO_ENABLE (out = Uint8Array(16)) */
  static txoe(port, tx, out) @ "xs_uartdiag_txoe";
  /** busy-poll for usec microseconds (max 50000) counting edges; out = Uint8Array(16): words TXD signal, TX pad, RXD signal, samples */
  static edges(port, tx, usec, out) @ "xs_uartdiag_edges";
  /** enable the UART bus + FIFO memory clock and release reset (pulse = 1 also pulses the reset); out = Uint8Array(24): clk_en, rst_en, mem_conf before, then after */
  static clock(port, pulse, out) @ "xs_uartdiag_clock";
  /** write count x 0x55 into the TX FIFO by AHB (mode 0) or APB (mode 1) address and watch STATUS for usec; out = Uint8Array(24) */
  static poke(port, mode, count, usec, out) @ "xs_uartdiag_poke";
  /** v84: all three UARTs + DPORT clock/reset + the tx/rx pads, 36 words (Uint8Array(144)); layout in uartdiag-native.c */
  static snap(tx, rx, out) @ "xs_uartdiag_snap";
  /** v84: what Moddable serial.c's `#if UART_NUM_MAX > 2` sees (bit 0), UART_NUM_MAX [15:8], SOC_UART_HP_NUM [23:16] */
  static build() @ "xs_uartdiag_build";
  /** v85: rxfifo_cnt [7:0], rx memory rd_addr [18:8], wr_addr [29:19] of a UART (one integer) */
  static rxInfo(port) @ "xs_uartdiag_rxinfo";
  /** v87: UART_CONF1 word: rxfifo_full_thrhd [6:0], rx_tout_thrhd [30:24], rx_tout_en [31] (rx-drain.js conf1Decode) */
  static rxConf(port) @ "xs_uartdiag_rxconf";
  /** v85: serial-fixed receive fix: rxMode(1|0) sets, returns the previous mode; rxMode() reads */
  static rxMode(mode) @ "xs_uartdiag_rxmode";
  /** v85: [staleCount, mode] (Uint8Array(8)) */
  static rxStats(out) @ "xs_uartdiag_rxstats";
  /** ESP-IDF uart driver (ring buffers + its own ISR) instead of the Moddable Serial; returns 0 or an esp_err_t */
  static idfOpen(port, tx, rx, baud) @ "xs_uartdiag_idf_open";
  /** non-blocking: returns bytes accepted (0..buffer.byteLength), 0 when the TX ring is full; never throws "output full" */
  static idfWrite(port, buffer) @ "xs_uartdiag_idf_write";
  /** read up to buffer.byteLength bytes without blocking; returns the count */
  static idfRead(port, buffer) @ "xs_uartdiag_idf_read";
  /** bytes waiting in the IDF driver RX ring (not the hardware rxfifo_cnt) */
  static idfRxCount(port) @ "xs_uartdiag_idf_rxcount";
  static idfClose(port) @ "xs_uartdiag_idf_close";
}
UartDiag.native = true;

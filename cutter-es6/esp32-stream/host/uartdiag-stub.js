/* Linux host build: no ESP32 registers; serial-io.js and diag-tests.js check UartDiag.native. */
export default class UartDiag {
  static regs() { return false; }
  static txCount() { return -1; }
  static rxCount() { return -1; }
  static loop() {}
  static route() {}
  static txoe() {}
  static edges() {}
  static clock() {}
  static poke() {}
  static snap() { return false; }
  static build() { return 0; }
  static rxInfo() { return -1; }
  static rxConf() { return -1; }
  static rxMode() { return 1; }
  static rxStats() {}
  static idfOpen() { return -1; }
  static idfWrite() { return 0; }
  static idfRead() { return 0; }
  static idfRxCount() { return -1; }
  static idfClose() {}
}
UartDiag.native = false;

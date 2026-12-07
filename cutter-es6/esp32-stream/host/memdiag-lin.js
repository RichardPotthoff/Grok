/*
 * Linux host build stand-in for memdiag.js: host.c counts malloc / free (glibc __libc_* wrappers), so
 * windowStop() is the peak extra heap during the window, as on the ESP32. Pointers are 8 bytes here and 4 on
 * the ESP32, so host figures for XS / parser structures are an upper bound (~1.5-2x the device's).
 * info() reports {free: -1, largest: -1, minFree: -1, inUse, peak}.
 */
export default class MemDiag {
  static info() @ "xs_memdiag_info";
  static windowStart() @ "xs_memdiag_window_start";
  static windowStop() @ "xs_memdiag_window_stop";
}
MemDiag.native = false;
MemDiag.shape = { free: 0, largest: 0, minFree: 0, inUse: 0, peak: 0 };   // property ids used by the native code

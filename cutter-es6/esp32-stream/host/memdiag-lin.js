/*
 * Linux host build stand-in for memdiag.js: host.c counts malloc / free (glibc __libc_* wrappers), so
 * windowStop() is the peak extra heap during the window, as on the ESP32. Pointers are 8 bytes here and 4 on
 * the ESP32, so host figures for XS / parser structures are an upper bound (~1.5-2x the device's).
 * info() reports {free: -1, largest: -1, minFree: -1, inUse, peak} (free / largest: see simFree below).
 */
function nativeInfo() @ "xs_memdiag_info";
function hostEnv(name) @ "xs_host_getenv";
// v94 host tests: ESP32_STREAM_simFree=<bytes> reports that much free system heap (and largest block), so the
// compile pre-check and the fresh-heap restart can be tested here; host.c drops it on MemDiag.restart().
// (Read at the first call, not at module load: this module is preloaded, i.e. run by the linker at build time.)
export default class MemDiag {
  static info() {
    const i = nativeInfo();
    const sim = hostEnv("ESP32_STREAM_simFree");
    if (sim !== undefined) { i.free = i.largest = Number(sim); i.minFree = -1; }
    return i;
  }
  static windowStart() @ "xs_memdiag_window_start";
  static windowStop() @ "xs_memdiag_window_stop";
  static parserPeak() @ "xs_memdiag_parser_peak";   // v94: largest parser arena since the last call (then reset); -1 = not tracked
  static stack() @ "xs_memdiag_stack";              // v94: native stack bytes never used by the main task; -1 on the host
  static xs() @ "xs_memdiag_xs";                    // v94: {chunkUsed, chunkHeld, slotUsed, slotHeld}: XS heaps (grow-only)
  static restart() @ "xs_memdiag_restart";          // v94: esp_restart() (host: re-exec)
}
MemDiag.native = false;
MemDiag.shape = { free: 0, largest: 0, minFree: 0, inUse: 0, peak: 0, chunkUsed: 0, chunkHeld: 0, slotUsed: 0, slotHeld: 0 };   // property ids used by the native code

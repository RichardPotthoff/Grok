/*
 * v92: system heap numbers for the job feasibility figures (ESP32: memdiag-native.c, IDF heap_caps;
 * the Linux host build maps this name to host/memdiag-lin.js, a malloc counter in host.c).
 *   info()        {free, largest, minFree}: 8-bit-capable heap now, its largest free block, lowest since boot
 *   windowStart() start watching the low-water mark (heap_caps_monitor_local_minimum_free_size_start)
 *   windowStop()  stop; returns the extra bytes the heap gave out at its peak during the window
 *                 (free at windowStart minus the lowest free seen since), e.g. the parser while compiling a job
 *   parserPeak()  v94: bytes of the largest parser arena (chunks + scan buffer + symbol table) since the last call
 *   stack()       v94: the main task's native stack low-water mark (uxTaskGetStackHighWaterMark, bytes)
 */
export default class MemDiag {
  static info() @ "xs_memdiag_info";
  static windowStart() @ "xs_memdiag_window_start";
  static windowStop() @ "xs_memdiag_window_stop";
  static parserPeak() @ "xs_memdiag_parser_peak";   // v94: largest parser arena since the last call (then reset); -1 = not tracked
  static stack() @ "xs_memdiag_stack";              // v94: native stack bytes never used by the main task; -1 on the host
  static xs() @ "xs_memdiag_xs";                    // v94: {chunkUsed, chunkHeld, slotUsed, slotHeld}: XS heaps (grow-only)
  static restart() @ "xs_memdiag_restart";          // v94: esp_restart() (host: re-exec)
}
MemDiag.native = true;
MemDiag.shape = { free: 0, largest: 0, minFree: 0, inUse: 0, peak: 0, chunkUsed: 0, chunkHeld: 0, slotUsed: 0, slotHeld: 0 };   // property ids used by the native code

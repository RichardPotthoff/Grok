/*
 * v92: system heap numbers for the job feasibility figures (ESP32: memdiag-native.c, IDF heap_caps;
 * the Linux host build maps this name to host/memdiag-lin.js, a malloc counter in host.c).
 *   info()        {free, largest, minFree}: 8-bit-capable heap now, its largest free block, lowest since boot
 *   windowStart() start watching the low-water mark (heap_caps_monitor_local_minimum_free_size_start)
 *   windowStop()  stop; returns the extra bytes the heap gave out at its peak during the window
 *                 (free at windowStart minus the lowest free seen since), e.g. the parser while compiling a job
 */
export default class MemDiag {
  static info() @ "xs_memdiag_info";
  static windowStart() @ "xs_memdiag_window_start";
  static windowStop() @ "xs_memdiag_window_stop";
}
MemDiag.native = true;
MemDiag.shape = { free: 0, largest: 0, minFree: 0, inUse: 0, peak: 0 };   // property ids used by the native code

/*
 * v118f-c: native G-code helper (ESP32 only, gcode-native-native.c + gcode-native-core.c). Samples one arc into
 * chords and formats its G1 lines in C, the same text as gcodeLines() / gcodeRing. main.js publishes the
 * class as globalThis.gcodeNative; es6/gcode.js and es6-cb/gcode-ring.js use it only when that global exists
 * (Node, host xst and the browser keep the pure-JS path).
 *
 *   const n = new GcodeNative();
 *   n.begin(seg, tol, flow, filament, travel, speed, width, nozzle, layer, nominalSpeed, nominalWidth, maxSpeed)
 *   n.arc(s, da, flags, width, dw, hl, dhl, dz, z, speed)   flags: 1 width, 2 dw, 4 hl, 8 dhl, 16 dz, 32 z, 64 speed present
 *   n.next()          next G1 line (string, no newline) or undefined at the end of the arc
 *   n.nextBytes(u8)   same, written into u8; returns the length, 0 at the end of the arc
 *   n.z()             current nozzle Z
 */
export default class GcodeNative extends Native("xs_gcoden_destructor") {
  constructor() { super(); native("xs_gcoden_constructor").call(this); }
  begin(seg, tol, flow, filament, travel, speed, width, nozzle, layer, nominalSpeed, nominalWidth, maxSpeed) @ "xs_gcoden_begin";
  arc(s, da, flags, width, dw, hl, dhl, dz, z, speed) @ "xs_gcoden_arc";
  next() @ "xs_gcoden_next";
  nextBytes(u8) @ "xs_gcoden_next_bytes";
  z() @ "xs_gcoden_z";
}

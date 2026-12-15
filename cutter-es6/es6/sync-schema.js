/**
 * v107g: the progress traits the board pushes to the app over the /sync WebSocket (esp32-stream/README.md "v107g").
 * Shared by the board (esp32-stream/main.js, preloaded: constants only, nothing mutable at module level) and the app
 * (es6/device-client.js makeBoardLink).
 *
 *   TRAITS          [[id, name, type], ...]  numeric traits; type u8 | u32 | f32 (little-endian on the wire)
 *   toWire(name, v) the number sent for a trait value (state / mode: index in STATES / MODES, hash: 8 hex digits)
 *   fromWire(name, n) the value back
 *   encode(view, values, names)  writes [id u8][value] for each name into the DataView, returns the byte count
 *   decode(view)    {name: value, ...} of a binary frame
 * "ws-json" sends the same values as JSON text ({"lines":38913,...}); text traits (name) are always JSON text frames.
 */
export const TRAITS = Object.freeze([
  Object.freeze([1, "hash", "u32"]),
  Object.freeze([2, "state", "u8"]),
  Object.freeze([3, "mode", "u8"]),
  Object.freeze([4, "lines", "u32"]),
  Object.freeze([5, "acks", "u32"]),
  Object.freeze([6, "bytes", "u32"]),
  Object.freeze([7, "z", "f32"]),
  Object.freeze([8, "free", "u32"]),
]);
export const TEXT_TRAITS = Object.freeze(["name"]);
export const STATES = Object.freeze(["idle", "running", "done", "stopped"]);
export const MODES = Object.freeze(["paced", "free"]);
const SIZE = Object.freeze({ u8: 1, u32: 4, f32: 4 });

export function toWire(name, v) {
  if (name === "state") return Math.max(0, STATES.indexOf(v));
  if (name === "mode") return Math.max(0, MODES.indexOf(v));
  if (name === "hash") return v ? parseInt(v, 16) >>> 0 : 0;
  return Number(v) || 0;
}
export function fromWire(name, n) {
  if (name === "state") return STATES[n] || "idle";
  if (name === "mode") return MODES[n] || "paced";
  if (name === "hash") return n ? (n >>> 0).toString(16).padStart(8, "0") : "";
  return n;
}
function traitByName(name) { for (const t of TRAITS) if (t[1] === name) return t; return null; }
function traitById(id) { for (const t of TRAITS) if (t[0] === id) return t; return null; }

export function encode(view, values, names) {
  let p = 0;
  for (const name of names) {
    const t = traitByName(name);
    if (!t || p + 1 + SIZE[t[2]] > view.byteLength) continue;
    const n = toWire(name, values[name]);
    view.setUint8(p++, t[0]);
    if (t[2] === "u8") view.setUint8(p, n);
    else if (t[2] === "u32") view.setUint32(p, n >>> 0, true);
    else view.setFloat32(p, n, true);
    p += SIZE[t[2]];
  }
  return p;
}
export function decode(view) {
  const o = {};
  let p = 0;
  while (p < view.byteLength) {
    const t = traitById(view.getUint8(p++));
    if (!t || p + SIZE[t[2]] > view.byteLength) break;   // unknown id: the rest of the frame cannot be parsed
    const n = t[2] === "u8" ? view.getUint8(p) : t[2] === "u32" ? view.getUint32(p, true) : Math.round(view.getFloat32(p, true) * 1000) / 1000;
    p += SIZE[t[2]];
    o[t[1]] = fromWire(t[1], n);
  }
  return o;
}

/**
 * Byte (character) G-code emitters: the same text as ../es6/gcode.js gcodeLines and
 * ./gcode-sink.js gcodeSink, but no line strings are built at all. Numbers are turned into
 * digits one at a time, most significant first, and every character goes straight out.
 *
 *   gcodeBytes(printer, put)         put(byte) is called for EVERY byte (header, "G1 X", digits,
 *                                    spaces, "\n"): no buffering whatsoever.
 *   gcodeBuf(printer, buf, flush)    bytes go into the caller's reused Uint8Array (>= 256 bytes);
 *                                    flush(buf, n) is called when it is nearly full and at end().
 *                                    On a device flush can write straight to serial / a file.
 *
 * Both return { begin(), row(s, dθ, extra), end() } like gcodeSink; feed them from the callback arc
 * stream:  const g = gcodeBuf(printer, new Uint8Array(512), (b, n) => out(b, n));
 *          g.begin(); cutterArcsCb((r) => g.row(r[0], r[1], r[2]), st); g.end();
 *
 * Output is byte-identical to gcodeLines (md5 / FNV checked for duck and spokeCam under Node, xst and
 * xst_instr; formatter fuzzed against fmt() with millions of values, see docs section 8).
 *
 * ---- Number formatting: what has to be identical -------------------------------------------
 * gcodeLines does NOT print x.toFixed(3). It prints fmt(x) = (Math.round(x * 1000) / 1000).toFixed(3).
 * That makes the toFixed worries go away: after Math.round the value is an integer v, and v / 1000
 * is the double nearest to v/1000, whose 3-decimal rendering is exactly the digits of v with a
 * point inserted (as long as |v| < ~1e15, error 1e-4 << 0.0005). So we compute v = Math.round(x * 1000)
 * with the very same expression (same double product, same Math.round half-up rule) and print the
 * digits of v: at least 4 digits ("0.005"), a "." before the last three. Subtleties:
 *   - halfway / binary cases (1.0005 -> "1.001" with fmt, "1.000" with bare toFixed(3)) are decided by
 *     Math.round(x * 1000), which we replicate exactly, not by toFixed;
 *   - -0 and tiny negatives: Math.round(-0.0004 * 1000) = -0, and (-0).toFixed(3) = "0.000" (bare
 *     (-0.0004).toFixed(3) would give "-0.000"). We write "-" only when v < 0, so -0 prints "0.000";
 *   - NaN, +-Infinity, |v| >= 1e15 (table version: 1e9), or a v that is not an integer: fall back to the string
 *     fmt(x) ("NaN", "Infinity", "1e+21", ...), written character by character (slow path, never hit by a
 *     print). The non-integer case is real: an older xst (Moddable XS, Dec 2026 build) returns the subnormal
 *     argument unchanged from Math.round(+-5e-324 * 1000) instead of 0, and fmt then prints "-0.000" for it;
 *     the fuzz found this, so the formatter must not assume that v is an integer;
 *   - F words are integers (Math.round(f || speed)): same digit loop without decimals, "0" for 0 / -0.
 * ---- Digit extraction ----------------------------------------------------------------------
 * Table version (default): a % 1000 is the thousandths, ((a - lo) / 1000) | 0 the integer part; each
 * group of three digits is one lookup in D3 ("000".."999" as bytes, in flash when preloaded). One float
 * division per number. Digit-loop version (opts.loop, and for |v| >= 1e9): a / 10^j with a < 10^(j+1)
 * gives the digit, (a / p) | 0 is exact; one float division per digit. In XS "/" always yields a double
 * (soft float on the ESP32, the "Floating Point" instrument counts it); "%", "-", "*" on integers stay
 * integer. A compare-and-subtract loop is division free but needs ~4.5 passes per digit.
 * ---- Drawbacks -------------------------------------------------------------------------------
 * Three more places that must follow ../es6/gcode.js (startText/endText/fmt/word order/F-only-when-
 * changed/Z rule), more code than a template string, and nothing can look back at a line (no
 * "same as previous line" tricks). The sampling loop is a copy of gcodeSink.row; keep both in sync
 * (bench-compare.js compares every variant's checksum).
 */
import { printerDefaults, stepPose, speedFor, samePoint } from "../es6/gcode.js";
import { startText, endText, fmt, meanProduct, FILAMENT_AREA } from "./gcode-sink.js";

const P10 = Object.freeze([1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15]);

/* "000" .. "999" as ASCII, three bytes each. Filled while the module loads: with `preload` that happens
   at build time and the table lives in flash (3 KB, read-only, never written afterwards). */
const D3 = new Uint8Array(3000);
for (let i = 0; i < 1000; i++) {
  D3[3 * i] = 48 + ((i / 100) | 0);
  D3[3 * i + 1] = 48 + (((i / 10) | 0) % 10);
  D3[3 * i + 2] = 48 + (i % 10);
}

/* UTF-8 of a string (header / footer text, slow-path numbers): out(byte) for each byte */
export function utf8(s, out) {
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c < 0x80) out(c);
    else if (c < 0x800) { out(0xc0 | (c >> 6)); out(0x80 | (c & 63)); }
    else {
      if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) { // surrogate pair
        const d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
      }
      if (c < 0x10000) { out(0xe0 | (c >> 12)); out(0x80 | ((c >> 6) & 63)); out(0x80 | (c & 63)); }
      else { out(0xf0 | (c >> 18)); out(0x80 | ((c >> 12) & 63)); out(0x80 | ((c >> 6) & 63)); out(0x80 | (c & 63)); }
    }
  }
}

/* ======================= variant 1: put(byte) per character ======================= */

/**
 * fmt(x) as bytes, table version: v = Math.round(x * 1000) split into the thousandths (a % 1000, one
 * table lookup = 3 bytes) and the integer part (1..3 digits, or 2 groups from 1000 up). One float
 * division per number instead of one per digit. |v| >= 1e9 (|x| >= 1e6 mm) takes the digit loop.
 */
export function putFixed3(put, x) {
  const v = Math.round(x * 1000);
  if (!(v > -1e9 && v < 1e9) || (v | 0) !== v) { putFixed3Loop(put, x); return; }   // not an integer: take the string path
  let a;
  if (v < 0) { put(45); a = -v; } else a = v + 0;     // + 0: -0 -> 0, prints "0.000"
  const lo = a % 1000;
  const ip = ((a - lo) / 1000) | 0;
  let g = ip, o;
  if (ip >= 1000) {
    const m = ip % 1000;
    g = ((ip - m) / 1000) | 0;
    o = 3 * g;
    if (g >= 100) put(D3[o]);
    if (g >= 10) put(D3[o + 1]);
    put(D3[o + 2]);
    o = 3 * m;
    put(D3[o]); put(D3[o + 1]); put(D3[o + 2]);
  } else {
    o = 3 * g;
    if (g >= 100) put(D3[o]);
    if (g >= 10) put(D3[o + 1]);
    put(D3[o + 2]);
  }
  put(46);
  o = 3 * lo;
  put(D3[o]); put(D3[o + 1]); put(D3[o + 2]);
}

/** fmt(x) as bytes, digit-loop version (any |v| < 1e15, then the string fallback): put(byte) per character */
export function putFixed3Loop(put, x) {
  const v = Math.round(x * 1000);
  if (!(v > -1e15 && v < 1e15) || Math.floor(v) !== v) { utf8(fmt(x), put); return; }
  let a = v;
  if (v < 0) { put(45); a = -v; }
  let k = 3;                                  // at least 4 digits: d.ddd
  while (k < 15 && a >= P10[k + 1]) k++;
  for (let j = k; j >= 0; j--) {
    if (j === 2) put(46);                     // "." before the last three digits
    const p = P10[j];
    const d = (a / p) | 0;
    a -= d * p;
    put(48 + d);
  }
}

/** String(v) of an integer-valued v as bytes */
export function putInt(put, v) {
  if (!(v > -1e15 && v < 1e15)) { utf8(String(v), put); return; }
  let a = v;
  if (v < 0) { put(45); a = -v; }
  let k = 0;
  while (k < 15 && a >= P10[k + 1]) k++;
  for (let j = k; j >= 0; j--) {
    const p = P10[j];
    const d = (a / p) | 0;
    a -= d * p;
    put(48 + d);
  }
}

/** Shared sampling loop (exported for the benchmark reference "sampling only"): calls line(x, y, z, wantZ, e, wantE, f, wantF) for every G1 */
export function sampler(printer, line) {
  const p = printerDefaults(printer);
  const pose = [0, 0, 0];
  const state = { s: 0, e: 0, z: 0, wq: null, fw: 0 };
  let lastF = null;
  let prevZ = null;
  let lx = 0, ly = 0, lz = 0; // v107k: last written point
  const seg = p.seg || 1;
  const tol = p.tol || 0.05;
  const flow = p.flow || 1;
  const filament = FILAMENT_AREA(p.filament || 1.75);
  // Per-row state, so that a row can be paused between two G1 lines and resumed (UART streaming with
  // flow control, gcode-ring.js): rowStart() copies everything it needs out of `extra` (the caller reuses
  // and overwrites it), rowRun(room) emits G1 lines until done (true) or room() says no (false).
  let rTravel = false, rW = 0, rDw = 0, rHl = 0, rDhl = 0, rDz = 0, rZAbs = null, rFAbs = null;
  let rZStart = 0, rN = 0, rDs = 0, rDda = 0, rI = 0;
  // same as gcodeSink.row (arcSamples + gcodeLines body fused)
  function rowStart(s, da, extra) {
    const len = Math.abs(s);
    const travel = len < 1e-9 || (extra && extra.width === 0);
    rTravel = travel;
    rW = extra && extra.width != null ? extra.width : (p.width || p.nozzle);
    rDw = extra && extra.dw != null ? extra.dw : 0;
    rHl = extra && extra.hl != null ? extra.hl : (p.layer || 0.2);
    rDhl = extra && extra.dhl != null ? extra.dhl : 0;
    rDz = extra && extra.dz != null ? extra.dz : 0;
    rZAbs = extra && extra.z != null ? extra.z : null;
    rFAbs = extra && extra.speed != null ? extra.speed : null;
    rZStart = state.z;
    let n = 1;
    if (!travel && Math.abs(da) > 1e-9 && len > 1e-9) {
      const nLen = Math.max(1, Math.ceil(len / seg - 1e-9)); // v99: 10.000000000000028 mm is 10 samples, not 11 (docs 5.1)
      const r = Math.abs(s / da);
      const maxAlpha = r > 1e-6 ? Math.min(Math.PI / 8, 2 * Math.sqrt(Math.max(0, 2 * tol / r))) : Math.PI / 8;
      const nAng = Math.max(1, Math.ceil(Math.abs(da) / maxAlpha));
      n = Math.max(nLen, nAng);
    }
    rN = n;
    rDs = s / n;
    rDda = da / n;
    rI = 0;
  }
  /** @param {null | (() => boolean)} room  called before every G1; false = pause (call rowRun again later) */
  function rowRun(room) {
    const n = rN, ds = rDs, dda = rDda, travel = rTravel, wMid = rW, dw = rDw, hlMid = rHl, dhl = rDhl;
    const dz = rDz, zAbs = rZAbs, fAbs = rFAbs, zStart = rZStart;
    for (let i = rI; i < n; i++) {
      if (room !== null && !room()) { rI = i; return false; }
      const t0 = i / n;
      const t = (i + 1) / n;
      const w0 = wMid + (t0 - 0.5) * dw;
      const width = wMid + (t - 0.5) * dw;
      const h0 = Math.max(0, hlMid + (t0 - 0.5) * dhl);
      const hl = Math.max(0, hlMid + (t - 0.5) * dhl);
      stepPose(pose, ds, dda);
      state.s += Math.abs(ds);
      if (!travel) state.e += (Math.abs(ds) * meanProduct(w0, width, h0, hl) * flow) / filament;
      const z = zAbs != null ? zAbs : zStart + dz * t;
      state.z = z;
      let f;
      if (travel) {
        f = p.travel;
        state.wq = null;
      } else if (fAbs != null) {
        f = fAbs;
      } else {
        if (state.wq == null || Math.abs(width - state.wq) > 0.005) {
          state.wq = width;
          state.fw = speedFor(p, width);
        }
        f = state.fw;
      }
      if (travel && samePoint(pose[0], pose[1], z, lx, ly, lz)) continue; // v107k
      lx = pose[0]; ly = pose[1]; lz = z;
      let wantZ = false;
      if (prevZ === null || Math.abs(z - prevZ) > 1e-4) { wantZ = true; prevZ = z; }
      const fr = Math.round(f || p.speed);
      let wantF = false;
      if (fr !== lastF) { wantF = true; lastF = fr; }
      line(pose[0], pose[1], z, wantZ, state.e, !travel, fr, wantF);
    }
    rI = n;
    return true;
  }
  function row(s, da, extra) { rowStart(s, da, extra); rowRun(null); }
  return { p, row, rowStart, rowRun, state };
}

/**
 * Per-character emitter: put(byte) for every byte of the file, nothing is buffered.
 * @param {object} printer printerDefaults() overrides
 * @param {(byte: number) => void} put
 * @param {{loop?: boolean}} [opts] loop: true = digit-loop number formatter instead of the 3-digit table (for A/B timing)
 */
export function gcodeBytes(printer, put, opts) {
  const fixed3 = opts && opts.loop ? putFixed3Loop : putFixed3;
  const line = (x, y, z, wantZ, e, wantE, f, wantF) => {
    put(71); put(49); put(32); put(88);          // "G1 X"
    fixed3(put, x);
    put(32); put(89);                            // " Y"
    fixed3(put, y);
    if (wantZ) { put(32); put(90); fixed3(put, z); }   // " Z"
    if (wantE) { put(32); put(69); fixed3(put, e); }   // " E"
    if (wantF) { put(32); put(70); putInt(put, f); }      // " F"
    put(10);
  };
  const { p, row } = sampler(printer, line);
  return {
    begin() { utf8(startText(p), put); put(10); },
    row,
    end() { utf8(endText(p), put); put(10); },
  };
}

/* ======================= variant 2: reused Uint8Array, flush(buf, n) ======================= */

export const MAXLINE = 192; // longest possible G1 line incl. slow-path numbers is < 160 bytes

/** fmt(x) into buf at n, table version (see putFixed3); returns the new n. Caller guarantees MAXLINE bytes of room. */
export function bufFixed3(buf, n, x) {
  const v = Math.round(x * 1000);
  if (!(v > -1e9 && v < 1e9) || (v | 0) !== v) return bufFixed3Loop(buf, n, x);
  let a;
  if (v < 0) { buf[n++] = 45; a = -v; } else a = v + 0;
  const lo = a % 1000;
  const ip = ((a - lo) / 1000) | 0;
  let g = ip, o;
  if (ip >= 1000) {
    const m = ip % 1000;
    g = ((ip - m) / 1000) | 0;
    o = 3 * g;
    if (g >= 100) buf[n++] = D3[o];
    if (g >= 10) buf[n++] = D3[o + 1];
    buf[n++] = D3[o + 2];
    o = 3 * m;
    buf[n++] = D3[o]; buf[n++] = D3[o + 1]; buf[n++] = D3[o + 2];
  } else {
    o = 3 * g;
    if (g >= 100) buf[n++] = D3[o];
    if (g >= 10) buf[n++] = D3[o + 1];
    buf[n++] = D3[o + 2];
  }
  buf[n++] = 46;
  o = 3 * lo;
  buf[n++] = D3[o]; buf[n++] = D3[o + 1]; buf[n++] = D3[o + 2];
  return n;
}

/** same, digit-loop version (any |v| < 1e15, then the string fallback) */
export function bufFixed3Loop(buf, n, x) {
  const v = Math.round(x * 1000);
  if (!(v > -1e15 && v < 1e15) || Math.floor(v) !== v) {
    const s = fmt(x);
    for (let i = 0; i < s.length; i++) buf[n++] = s.charCodeAt(i);   // ASCII: digits . e + - NaN Infinity
    return n;
  }
  let a = v;
  if (v < 0) { buf[n++] = 45; a = -v; }
  let k = 3;
  while (k < 15 && a >= P10[k + 1]) k++;
  for (let j = k; j >= 0; j--) {
    if (j === 2) buf[n++] = 46;
    const p = P10[j];
    const d = (a / p) | 0;
    a -= d * p;
    buf[n++] = 48 + d;
  }
  return n;
}

export function bufInt(buf, n, v) {
  if (!(v > -1e15 && v < 1e15)) {
    const s = String(v);
    for (let i = 0; i < s.length; i++) buf[n++] = s.charCodeAt(i);
    return n;
  }
  let a = v;
  if (v < 0) { buf[n++] = 45; a = -v; }
  let k = 0;
  while (k < 15 && a >= P10[k + 1]) k++;
  for (let j = k; j >= 0; j--) {
    const p = P10[j];
    const d = (a / p) | 0;
    a -= d * p;
    buf[n++] = 48 + d;
  }
  return n;
}

/**
 * Buffered emitter: bytes are written into `buf` (reused; flush(buf, n) is called with the first n
 * bytes when fewer than MAXLINE are free, and at end()). A line never straddles two flushes, except
 * header / footer text which is flushed in pieces. flush must consume the bytes synchronously.
 * @param {object} printer printerDefaults() overrides
 * @param {Uint8Array} buf at least 256 bytes
 * @param {(buf: Uint8Array, n: number) => void} flush
 * @param {{loop?: boolean}} [opts] loop: true = digit-loop number formatter instead of the 3-digit table (for A/B timing)
 */
export function gcodeBuf(printer, buf, flush, opts) {
  const fixed3 = opts && opts.loop ? bufFixed3Loop : bufFixed3;
  const cap = buf.length;
  if (cap < 256) throw new RangeError("gcodeBuf: buffer must be at least 256 bytes");
  let pos = 0;
  const line = (x, y, z, wantZ, e, wantE, f, wantF) => {
    let n = pos;
    if (n > cap - MAXLINE) { flush(buf, n); n = 0; }
    buf[n++] = 71; buf[n++] = 49; buf[n++] = 32; buf[n++] = 88;   // "G1 X"
    n = fixed3(buf, n, x);
    buf[n++] = 32; buf[n++] = 89;                                  // " Y"
    n = fixed3(buf, n, y);
    if (wantZ) { buf[n++] = 32; buf[n++] = 90; n = fixed3(buf, n, z); }
    if (wantE) { buf[n++] = 32; buf[n++] = 69; n = fixed3(buf, n, e); }
    if (wantF) { buf[n++] = 32; buf[n++] = 70; n = bufInt(buf, n, f); }
    buf[n++] = 10;
    pos = n;
  };
  const { p, row } = sampler(printer, line);
  const text = (s) => {                       // header / footer: rare, byte by byte with a bounds check
    utf8(s, (b) => { if (pos >= cap) { flush(buf, pos); pos = 0; } buf[pos++] = b; });
    if (pos >= cap) { flush(buf, pos); pos = 0; }
    buf[pos++] = 10;
  };
  return {
    begin() { text(startText(p)); },
    row,
    end() { text(endText(p)); flush(buf, pos); pos = 0; },
  };
}

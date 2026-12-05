// Fuzz test of the byte number formatters (gcode-bytes.js) against fmt(x) = (Math.round(x*1000)/1000).toFixed(3)
// and against String(v) for F words, ON THE ENGINE IT RUNS ON (so on the ESP32 it checks the device's own
// Math.round / toFixed). Deterministic PRNG: every engine sees the same values. A library (no top-level state,
// so it can be preloaded); the CLI is bench-fuzz-format.js.
import { putFixed3, putFixed3Loop, putInt, bufFixed3, bufFixed3Loop, bufInt } from "./gcode-bytes.js";
import { fmt } from "./gcode-sink.js";

/**
 * @param {number} N size: about 8 * N values are tested (N = 2e6 -> 16 M values, N = 1500 -> 12 k)
 * @returns {{tested:number, mismatches:number, bareToFixedDiffersFromFmt:number, categories:object, firstMismatches:object[]}}
 */
export function runFuzz(N) {
  let seed = 0x9e3779b9;
  const rnd = () => { // xorshift32 -> [0,1)
    seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
    return seed / 4294967296;
  };
  const F = new Float64Array(1), U = new Uint32Array(F.buffer); // little-endian
  const nextUp = (x) => { F[0] = x; if (x === 0) return 5e-324; if (x > 0) { if (++U[0] === 0) U[1]++; } else { if (U[0]-- === 0) U[1]--; } return F[0]; };
  const nextDown = (x) => -nextUp(-x);
  const randBits = () => { U[0] = (rnd() * 4294967296) >>> 0; U[1] = (rnd() * 4294967296) >>> 0; return F[0]; };

  const tmp = new Uint8Array(64); let m = 0;
  const put = (b) => { tmp[m++] = b; };
  const bbuf = new Uint8Array(256);
  const str = (a, n) => { let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(a[i]); return s; };

  let tested = 0, bad = 0, bareDiffers = 0; const shown = [];
  function note(kind, x, want, got) { bad++; if (shown.length < 8) shown.push({ kind, x: Object.is(x, -0) ? "-0" : String(x), want, got }); }
  function check(x) {
    tested++;
    const want = fmt(x);
    if (Number.isFinite(x) && Math.abs(x) < 1e21 && x.toFixed(3) !== want) bareDiffers++; // informational: bare toFixed(3) is NOT what gcodeLines prints
    m = 0; putFixed3(put, x); const a = str(tmp, m);
    if (a !== want) note("put", x, want, a);
    const n = bufFixed3(bbuf, 10, x); const b = str(bbuf.subarray(10, n), n - 10);
    if (b !== want) note("buf", x, want, b);
    m = 0; putFixed3Loop(put, x); const c = str(tmp, m);
    if (c !== want) note("putLoop", x, want, c);
    const n2 = bufFixed3Loop(bbuf, 10, x); const d = str(bbuf.subarray(10, n2), n2 - 10);
    if (d !== want) note("bufLoop", x, want, d);
  }
  function checkInt(v) {
    tested++;
    const want = String(v);
    m = 0; putInt(put, v); const a = str(tmp, m);
    if (a !== want) note("putInt", v, want, a);
    const n = bufInt(bbuf, 3, v); const b = str(bbuf.subarray(3, n), n - 3);
    if (b !== want) note("bufInt", v, want, b);
  }

  const cats = {};
  const cat = (name, fn) => { const t0 = tested, b0 = bad; fn(); cats[name] = [tested - t0, bad - b0]; };

  // 1. edge list
  const EDGE = [0, -0, 5e-324, -5e-324, 1e-300, 0.0004, 0.0005, 0.00049999999999999, 0.0005000000000001, -0.0004, -0.0005, -0.0006, 0.0015, 0.0025, 1.0005, 2.0005, 1.005, 0.1, 0.2, 0.3, 0.7, 1, -1, 10, 99.9995, 99.9994999, 999.9995, 1e3, 1e5, 123456.789, 1e6, 1e9, 1e10, 2147483.647, 2147483.648, 4294967.295, 1e11, 1e12 + 0.0005, 999999999999.9995, 1e12, 4.5e12, 1e13, 1e14, 1e15 / 1000 - 0.001, 1e15 / 1000, 1e15 / 1000 + 0.001, 1e16, 2 ** 53, 2 ** 53 + 2, 1e20, 1e21, 1.7976931348623157e308, -1.7976931348623157e308, Infinity, -Infinity, NaN];
  cat("edge list (+- each, +-1 ulp)", () => { for (const e of EDGE) for (const s of [1, -1]) { const x = e * s; check(x); check(nextUp(x)); check(nextDown(x)); } });
  // 2. uniform coordinates and E-like values
  cat("uniform +-300", () => { for (let i = 0; i < N; i++) check((rnd() * 2 - 1) * 300); });
  cat("uniform 0..5000 (E)", () => { for (let i = 0; i < N / 2; i++) check(rnd() * 5000); });
  // 3. exact halfway points k/1000 + 0.0005 and neighbours, multiples of 0.001, with ulp neighbours
  cat("halfway k/2000 +-ulps", () => { for (let i = 0; i < N / 2; i++) { const k = Math.floor(rnd() * 2e6) - 1e6; const x = (2 * k + 1) / 2000; check(x); check(nextUp(x)); check(nextDown(x)); } });
  cat("multiples k/1000 +-ulps", () => { for (let i = 0; i < N / 2; i++) { const k = Math.floor(rnd() * 2e8) - 1e8; const x = k / 1000; check(x); check(nextUp(x)); check(nextDown(x)); } });
  cat("k*0.001 accumulated", () => { let x = 0; for (let i = 0; i < N / 2; i++) { x += 0.001; check(x); check(-x); } });
  // 4. tiny and around the rounding threshold of zero
  cat("tiny log-uniform +-", () => { for (let i = 0; i < N / 4; i++) { const x = Math.pow(10, -320 + rnd() * 322); check(x); check(-x); } });
  cat("around 1e6 (table limit |v| < 1e9)", () => { for (let i = 0; i < N / 8; i++) { const x = (1 + (rnd() - 0.5) * 2e-3) * 1e6; check(x); check(-x); const y = rnd() * 2e6; check(y); } });
  cat("|x| < 0.002", () => { for (let i = 0; i < N / 4; i++) check((rnd() * 2 - 1) * 0.002); });
  // 5. magnitudes up to and beyond the 1e15 switch (v = 1e15 means x = 1e12)
  cat("log-uniform 1e-3..1e30", () => { for (let i = 0; i < N / 2; i++) { const x = Math.pow(10, -3 + rnd() * 33) * (rnd() < 0.5 ? -1 : 1); check(x); } });
  cat("around 1e12 (slow-path switch)", () => { for (let i = 0; i < N / 8; i++) { const x = (1 + (rnd() - 0.5) * 1e-3) * 1e12; check(x); check(-x); } });
  // 6. random 64-bit patterns (NaN, Infinity, subnormals, huge)
  cat("random bit patterns", () => { for (let i = 0; i < N / 4; i++) check(randBits()); });
  // 7. F words: integers
  cat("F ints", () => { for (const v of [0, -0, 1, -1, 9, 10, 99, 100, 1800, 6000, 1e5, 2147483647, 2147483648, -2147483648, 1e9, 1e14, 999999999999999, 1e15, -1e15, 1e15 + 2, 2 ** 53, 1e21, 1e22, NaN, Infinity, -Infinity]) checkInt(v);
    for (let i = 0; i < N / 4; i++) checkInt(Math.round(rnd() * 30000)); for (let i = 0; i < N / 8; i++) checkInt(Math.round((rnd() * 2 - 1) * Math.pow(10, rnd() * 16))); });

  return { tested, mismatches: bad, bareToFixedDiffersFromFmt: bareDiffers, categories: cats, firstMismatches: shown };
}

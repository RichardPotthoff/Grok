// Shared by the browser (worker) and the Node backend: same file, same result.
// Runs a script with the real DrawingRepl, captures what it show()s / show3D()s,
// and turns the chosen block into G-code with gcodeLines() from es6/gcode.js.
import { DrawingRepl } from "../es6/drawing-repl.js";
import { gcodeLines } from "../es6/gcode.js";

class CaptureRepl extends DrawingRepl {
  constructor() { super(); this.cap = { show: [], show3D: [] }; }
  ui() {   // v107l: the drawing functions are the ui object passed to render2D(ui) / render3D(ui, p)
    const ui = super.ui();
    const cap = this.cap;
    const show = ui.show, show3D = ui.show3D;
    ui.show = (b, opts) => { const r = show(b, opts); cap.show.push(r && r.root ? r.root : b); return r; };
    ui.show3D = (b, printer) => { cap.show3D.push({ block: b, printer }); return show3D(b, printer); };
    return ui;
  }
}

// --- tiny sync sha256 (crypto.subtle is not available on plain http pages) ---
const K = new Uint32Array([
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
export function sha256Hex(bytes) {
  const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const n = bytes.length, padLen = ((n + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen); buf.set(bytes); buf[n] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, Math.floor(n / 0x20000000)); dv.setUint32(padLen - 4, (n << 3) >>> 0);
  const w = new Uint32Array(64), rr = (x, k) => (x >>> k) | (x << (32 - k));
  for (let o = 0; o < padLen; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + 4 * i);
    for (let i = 16; i < 64; i++) {
      const a = w[i-15], b = w[i-2];
      w[i] = (w[i-16] + (rr(a,7) ^ rr(a,18) ^ (a >>> 3)) + w[i-7] + (rr(b,17) ^ rr(b,19) ^ (b >>> 10))) >>> 0;
    }
    let [a,b,c,d,e,f,g,h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rr(e,6) ^ rr(e,11) ^ rr(e,25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rr(a,2) ^ rr(a,13) ^ rr(a,22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0]+=a; H[1]+=b; H[2]+=c; H[3]+=d; H[4]+=e; H[5]+=f; H[6]+=g; H[7]+=h;
  }
  return [...H].map((x) => x.toString(16).padStart(8, "0")).join("");
}

/**
 * Generate G-code for one script.
 * Prefers show3D captures (last one), otherwise show().
 * Returns { ok, name, via, count, bytes, sha, text, ms, error }.
 * `text` is the file body: every G-code string followed by "\n" (same as downloadLines).
 */
export async function generate(src, name = "") {
  const t0 = Date.now();
  const out = { ok: false, name, via: "", count: 0, bytes: 0, sha: "", text: "", ms: 0, error: "" };
  try {
    const repl = new CaptureRepl();
    await repl.run(src, { scriptId: "poc", scriptName: name });
    let block, printer, via;
    const c3 = repl.cap.show3D;
    if (c3.length) { ({ block, printer } = c3[c3.length - 1]); via = "show3D"; }
    else if (repl.cap.show.length) { block = repl.cap.show[repl.cap.show.length - 1]; via = "show"; }
    else throw new Error("script never calls show() or show3D(): no path to print");
    const parts = [];
    for (const line of gcodeLines(block, printer || {})) parts.push(line + "\n");
    out.via = via; out.count = parts.length;
    out.text = parts.join("");
    const bytes = new TextEncoder().encode(out.text);
    out.bytes = bytes.length; out.sha = sha256Hex(bytes);
    out.ok = true;
  } catch (e) {
    out.error = String(e && e.message ? e.message : e);
  }
  out.ms = Date.now() - t0;
  return out;
}

export function excerpt(text, head = 6, tail = 3) {
  const lines = text.split("\n"); if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length <= head + tail + 1) return lines.join("\n");
  return lines.slice(0, head).join("\n") + `\n… (${lines.length - head - tail} more lines) …\n` + lines.slice(-tail).join("\n");
}

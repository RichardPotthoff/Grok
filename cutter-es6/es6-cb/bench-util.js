// Small engine-neutral helpers shared by the bench scripts and ../esp32-bench.
export const print = globalThis.print || ((s) => (globalThis.trace ? trace(s + "\n") : console.log(s)));
/** script arguments: Node argv, or globalThis.__args set by a wrapper (xst takes only file names) */
export const args = globalThis.__args || (typeof process !== "undefined" ? process.argv.slice(2) : []);
export const now = (typeof performance !== "undefined" && performance.now) ? () => performance.now() : () => Date.now();

/**
 * G-code text checksum: FNV-1a 32-bit over every character of every line
 * followed by "\n" (i.e. the downloaded file; gcodeLines' start/end strings
 * contain "\n" themselves). Also counts yields, physical lines and bytes.
 */
export class Hasher {
  constructor() { this.reset(); }
  reset() { this.h = 0x811c9dc5; this.yields = 0; this.lines = 0; this.bytes = 0; }
  add(line) {
    let h = this.h;
    for (let i = 0; i < line.length; i++) {
      const c = line.charCodeAt(i);
      if (c === 10) this.lines++;
      h = Math.imul(h ^ c, 0x01000193);
    }
    h = Math.imul(h ^ 10, 0x01000193);
    this.h = h; this.yields++; this.lines++; this.bytes += line.length + 1;
  }
  hex() { return (this.h >>> 0).toString(16).padStart(8, "0"); }
}

/**
 * Same checksum as Hasher but fed with bytes (gcode-bytes.js): put(byte) or flush(buf, n).
 * h / bytes / lines (= number of "\n" bytes = physical lines) are comparable with Hasher.
 */
export class ByteHasher {
  constructor() { this.reset(); }
  reset() { this.h = 0x811c9dc5; this.lines = 0; this.bytes = 0; }
  put(b) { this.h = Math.imul(this.h ^ b, 0x01000193); this.bytes++; if (b === 10) this.lines++; }
  flush(buf, n) {
    let h = this.h, l = 0;
    for (let i = 0; i < n; i++) { const b = buf[i]; if (b === 10) l++; h = Math.imul(h ^ b, 0x01000193); }
    this.h = h; this.bytes += n; this.lines += l;
  }
  hex() { return (this.h >>> 0).toString(16).padStart(8, "0"); }
}

/** Turn emitted bytes back into text lines: out(line) per "\n" (for md5 / diff against gcodeLines output). ASCII only. */
export class LineSplitter {
  constructor(out) { this.out = out; this.cur = ""; }
  put(b) { if (b === 10) { this.out(this.cur); this.cur = ""; } else this.cur += String.fromCharCode(b); }
  flush(buf, n) { for (let i = 0; i < n; i++) this.put(buf[i]); }
}

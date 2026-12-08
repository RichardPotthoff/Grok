/**
 * script-store.js back end on the Moddable `file` module (v92): LittleFS on the ESP32 ("storage" partition,
 * see partitions.csv), plain files on the Linux host build. `root` ends with "/".
 */
import { File, Iterator, System } from "file";

export function fsFile(root) {
  const p = (f) => root + f;
  return {
    list() {
      const out = [];
      for (const e of new Iterator(root)) {
        if (e.length === undefined) continue;   // directories (".", ".." on LittleFS)
        out.push({ file: e.name, size: e.length });
      }
      return out;
    },
    read(f) {
      const h = new File(p(f));
      try { return h.read(String); } finally { h.close(); }
    },
    /** v94: sequential reads of a big file (the G-code store): {size, read(n) -> ArrayBuffer, close()} */
    reader(f) {
      let h = new File(p(f));
      return { size: h.length, read(n) { return h.read(ArrayBuffer, n); }, close() { if (h) { h.close(); h = null; } } };
    },
    remove(f) { try { return File.delete(p(f)); } catch (e) { return false; } },
    open(f) {
      const h = new File(p(f), true);
      // File.write takes an ArrayBuffer (or a string), not a view
      const whole = (v) => (v.byteOffset === 0 && v.byteLength === v.buffer.byteLength ? v.buffer : v.slice().buffer);
      return { write(view) { h.write(whole(view)); }, close() { h.close(); } };
    },
    rename(from, to) { File.rename(p(from), to); },
    info() {   // LittleFS: {total, used} bytes; the Linux host build has no totals (null)
      try { const i = System.info(); return i && i.total > 0 ? { total: i.total, used: i.used } : null; } catch (e) { return null; }
    },
  };
}

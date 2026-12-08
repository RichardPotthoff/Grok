/**
 * Script store on the ESP32's flash (v92): saved drawing-REPL scripts, a few kB each.
 *
 * Names are the app's script paths ("duck", "lib/duck-outline"): letters, digits, space, "-", "_", "."
 * in "/"-separated segments, max 64 characters, no "..". On the file system a name is one flat file
 * `<root><encodeURIComponent(name)>.js` (no directories: "/" becomes %2F), so listing is one directory walk.
 * Writes go to `<file>.tmp` first and are renamed over the old file when complete (LittleFS and POSIX
 * rename replace atomically): a power cut or an aborted upload never leaves half a script.
 *
 * `fs` is injected (fs-file.js = Moddable `file` module on the ESP32 / Linux host; an in-memory one in tests):
 *   fs.list() -> [{file, size}], fs.read(file) -> string, fs.remove(file) -> bool,
 *   fs.open(file) -> {write(view), close()}, fs.rename(fromFile, toFile), fs.info() -> {total, used} | null
 *
 * v94: the same store holds the app's uploaded G-code: makeScriptStore(fs, {ext: ".gcode", maxScript: <bytes>,
 * single: true}) — names end in ".gcode" instead of ".js" (the two never see each other's files), and `single`
 * deletes every other file of the store before an upload starts (one G-code file of ~1 MB at a time: the flash
 * has room for one, not for an old and a new copy side by side).
 */
export const MAX_NAME = 64;
export const MAX_SCRIPT = 32768;

const SEGMENT = /^[A-Za-z0-9 _.\-]+$/;

/** normalized name, or throws Error("bad script name: …") */
export function scriptName(name, ext = ".js") {
  let n = String(name == null ? "" : name).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (n.toLowerCase().endsWith(ext)) n = n.slice(0, -ext.length);
  if (!n || n.length > MAX_NAME) throw new Error("bad script name: 1.." + MAX_NAME + " characters");
  for (const seg of n.split("/")) {
    if (!seg || seg === "." || seg === ".." || !SEGMENT.test(seg) || seg.trim() !== seg)
      throw new Error("bad script name: \"" + n + "\" (segments of letters, digits, space, - _ . ; no ..)");
  }
  return n;
}
export const fileOf = (name, ext = ".js") => encodeURIComponent(name) + ext;
export function nameOf(file, ext = ".js") {
  if (!file.endsWith(ext)) return null;
  try { return scriptName(decodeURIComponent(file.slice(0, -ext.length)), ext); } catch (e) { return null; }
}

export function makeScriptStore(fs, opts) {
  const maxScript = (opts && opts.maxScript) || MAX_SCRIPT;
  const ext = (opts && opts.ext) || ".js";
  const single = !!(opts && opts.single);
  const norm = (name) => scriptName(name, ext);
  const fileOfName = (name) => fileOf(norm(name), ext);
  function list() {
    const out = [];
    for (const e of fs.list()) {
      const name = nameOf(e.file, ext);
      if (name !== null) out.push({ name, size: e.size });
    }
    out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return out;
  }
  function exists(name) {
    const f = fileOfName(name);
    for (const e of fs.list()) if (e.file === f) return true;
    return false;
  }
  return {
    maxScript, ext,
    list,
    exists,
    name: norm,
    file: fileOfName,
    /** text, or undefined if there is no such script */
    read(name) {
      const f = fileOfName(name);
      for (const e of fs.list()) if (e.file === f) return e.size ? fs.read(f) : "";
      return undefined;
    },
    remove(name) { return fs.remove(fileOfName(name)); },
    info() {
      const i = fs.info();
      const l = list();
      let bytes = 0;
      for (const e of l) bytes += e.size;
      return { scripts: l.length, bytes, total: i ? i.total : -1, used: i ? i.used : -1, maxScript };
    },
    /** streaming upload: writer for `length` bytes (Content-Length), committed when all have arrived */
    begin(name, length) {
      const n = norm(name);
      if (!(length >= 0)) throw new Error("length required");
      if (length > maxScript) throw new Error((ext === ".js" ? "script" : "file") + " too large: " + length + " > " + maxScript + " bytes");
      if (single) for (const e of list()) if (e.name !== n) fs.remove(fileOf(e.name, ext));
      const i = fs.info();
      if (i && i.total > 0 && i.total - i.used < length + 8192) throw new Error("flash store full (" + i.used + " of " + i.total + " bytes used)");
      const f = fileOf(n, ext), tmp = f + ".tmp";
      if (single) fs.remove(f);      // no room for the old and the new copy side by side
      fs.remove(tmp);
      const h = fs.open(tmp);
      let got = 0, open = true;
      return {
        name: n,
        get received() { return got; },
        write(view) {
          if (got + view.byteLength > length) throw new Error("more data than content-length");
          h.write(view);
          got += view.byteLength;
        },
        commit() {
          h.close(); open = false;
          if (got !== length) { fs.remove(tmp); throw new Error("incomplete upload: " + got + " of " + length + " bytes"); }
          fs.rename(tmp, f);
          return { name: n, size: got };
        },
        abort() { if (open) { try { h.close(); } catch (e) {} open = false; } fs.remove(tmp); },
      };
    },
  };
}

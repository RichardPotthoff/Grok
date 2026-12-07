/**
 * Print jobs from the app (v92): a drawing-REPL script compiled and run ON THE ESP32.
 *
 * The script is the same language as in the app (es6/drawing-repl.js DrawingRepl.run: an async function body
 * compiled with `new Function(...apiNames, body)`, the API injected as parameters): seg, turn, seq, ata,
 * biarc, place, arrange, helix, spokeMesh, printer, store, load, print, …, and `await load("brickwork")`.
 * What it prints (first that applies):
 *   stream(block, p)            v92, device only (in the app it is the same as downloadGcode)
 *   downloadGcode(name, block, p)
 *   show3D(block, p)            the preview of a print script, so the app's print scripts run unchanged
 * Printer settings: `job.printer` is the base; the script's printer(over) adds to it.
 * Saved device scripts are the library: load("duck/cutter") runs the device script "duck" once per job
 * (quiet, its store() names are qualified as "duck/…", as in the app) and returns the stored value.
 *
 * Injected: DrawingRepl, printerDefaults, store (script-store.js or null), log, now.
 */
const BODY_LINES = 2;   // DrawingRepl.run puts 2 lines before the script body ("use strict"; return (async () => {)
// Where a stack frame of a `new Function` body says it is: XS "at anonymous (#5:4)", V8 "<anonymous>:4:3".
const FRAME = /\(#\d+:(\d+)\)|<anonymous>:(\d+):\d+/;
let header = -1;   // lines the engine puts before a Function body (XS 1, V8 2); -1 = no line numbers (stripped device build)
function calibrate() {
  if (header !== -1) return header;
  try { (new Function("\n\nnull.x;"))(); } catch (e) {
    const m = FRAME.exec(String(e && e.stack || ""));
    header = m ? Number(m[1] || m[2]) - 3 : -2;
  }
  return header;
}

/** {phase: "syntax" | <phase>, name, message, line?}: line is the script line when the engine reports one */
export function errorInfo(e, phase) {
  const name = (e && e.name) || "Error";
  const message = String(e && e.message !== undefined ? e.message : e);
  const out = { phase: name === "SyntaxError" ? "syntax" : phase, name, message };
  const h = calibrate();
  const m = h >= 0 ? FRAME.exec(String(e && e.stack || "")) : null;
  if (m) { const line = Number(m[1] || m[2]) - h - BODY_LINES; if (line >= 1) out.line = line; }
  return out;
}

export function makeJobRunner({ DrawingRepl, printerDefaults, store = null, log = () => {}, now = Date.now, maxScript = 24576 }) {
  class DeviceRepl extends DrawingRepl {
    constructor(base) {
      super();
      this.base = base || {};
      this.queued = null;
      this.preview = null;
      this.ranDevice = new Set();
    }
    api() {
      const a = super.api();
      const self = this;
      const toPrinter = (p) => (p && typeof p === "object" ? p : printerDefaults(self.base));
      a.printer = (over) => printerDefaults({ ...self.base, ...(over || {}) });
      // a library script (load() → device script, run quiet) does not choose what is printed
      a.stream = (block, p) => { if (self._quiet) return null; self.queued = { block, printer: toPrinter(p), via: "stream" }; return "queued"; };
      a.downloadGcode = (name, block, p) => { if (self._quiet) return null; self.queued = { block, printer: toPrinter(p), via: "downloadGcode" }; return "queued for the printer"; };
      a.show3D = (block, p) => { if (block && !self._quiet) self.preview = { block, printer: toPrinter(p), via: "show3D" }; return null; };
      a.preview3d = a.show3D;
      a.showGcode = async () => null;
      a.tube = () => null;
      a.device = true;
      return a;
    }
  }

  /** load() of a name nobody stored yet: the device script whose name is the key or a prefix of it */
  function importer(repl) {
    return async (key) => {
      if (!store) return false;
      let best = null;
      for (const e of store.list()) {
        if ((key === e.name || key.startsWith(e.name + "/")) && (!best || e.name.length > best.length)) best = e.name;
      }
      if (!best || repl.ranDevice.has(best)) return false;
      repl.ranDevice.add(best);
      const text = store.read(best);
      log(`job: load("${key}") runs device script ${best} (${text.length} B)`);
      try {
        await repl.run(text, { scriptId: "device:" + best, scriptName: best, quiet: true });
      } catch (e) {
        const info = errorInfo(e, "runtime");
        const err = new Error(`in device script "${best}"${info.line ? " line " + info.line : ""}: ${info.message}`);
        err.name = info.name;
        err.deviceScript = best;
        throw err;
      }
      return true;
    };
  }

  /**
   * @param {{script: string, printer?: object, name?: string}} job
   * @returns {Promise<{ok: true, block, printer, via, log, ms, devScripts} | {ok: false, error, log, ms}>}
   */
  async function run(job) {
    const t0 = now();
    if (!job || typeof job !== "object") return { ok: false, error: { phase: "request", message: "job must be a JSON object" }, log: [], ms: 0 };
    const script = job.script;
    if (typeof script !== "string" || !script.trim()) return { ok: false, error: { phase: "request", message: "job.script (string) is required" }, log: [], ms: 0 };
    if (script.length > maxScript) return { ok: false, error: { phase: "request", message: "job.script too large: " + script.length + " > " + maxScript }, log: [], ms: 0 };
    if (job.printer !== undefined && (job.printer === null || typeof job.printer !== "object")) return { ok: false, error: { phase: "request", message: "job.printer must be an object" }, log: [], ms: 0 };
    const repl = new DeviceRepl(job.printer);
    repl._import = importer(repl);
    try {
      await repl.run(script, { scriptId: "job", scriptName: "", quiet: false });
    } catch (e) {
      const error = e && e.deviceScript ? { phase: "library", name: e.name, message: e.message, script: e.deviceScript } : errorInfo(e, "runtime");
      return { ok: false, error, log: repl.log.slice(-20), ms: now() - t0 };
    }
    const pick = repl.queued || repl.preview;
    const done = { log: repl.log.slice(-20), ms: now() - t0, devScripts: [...repl.ranDevice] };
    if (!pick) return { ok: false, error: { phase: "result", message: "the script printed nothing: call stream(block, printer(...)) (or downloadGcode / show3D)" }, ...done };
    if (!pick.block || typeof pick.block.arcs !== "function") return { ok: false, error: { phase: "result", message: pick.via + ": not a block" }, ...done };
    return { ok: true, block: pick.block, printer: pick.printer, via: pick.via, ...done };
  }
  return { run };
}

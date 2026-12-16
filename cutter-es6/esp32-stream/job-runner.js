/**
 * Print jobs from the app (v92): a drawing-REPL script compiled and run ON THE ESP32.
 *
 * The script is the same language as in the app (es6/drawing-repl.js DrawingRepl.run: an async function body
 * compiled with `new Function(...apiNames, body)`, the API injected as parameters): seg, turn, seq, ata,
 * biarc, placeat (v107 placement: seq + placeat), place, arrange, helix, spokeMesh, printer, store, load, print, …, and `await load("brickwork")`.
 * What it prints (first that applies):
 *   return {print3D(p) → block, printer?, …}   v98: only print3D() is called (v105: renamed from print) (render3D / render2D / info are for
 *                               the app); p = printer(result.printer) on top of job.printer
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

/**
 * v94: system heap a runtime compile of `chars` characters needs on the ESP32 (32-bit XS), with ~10 % to spare.
 * XS parses into an arena of 4 KB chunks (the tree, then the byte-code list) and allocates the finished code while
 * the arena is still alive; measured with a 32-bit xst (same parser, parser buffer 1024 / table 17 as on the board):
 *   1270 chars (the duck library)   arena 32768 B + code 2071 B
 *   2560 chars (the library job)    arena 49152 B + code 3149 B
 *   2968 chars (the spine example)  arena 61440 B + code 4036 B
 * i.e. about 12 KB + 19 B per character. Wider code (long expressions, many literals) needs more, so this is an
 * estimate for a refusal with numbers instead of a failed allocation, not a promise.
 */
export const compileNeed = (chars) => 12288 + 19 * chars;
/** 'out of memory' error of the compile (or of the pre-check): {phase: "memory", name, message, need?, free?} */
export function memoryError(message, extra) { return { ...extra, phase: "memory", name: "RangeError", message }; }
// XS: fxParserCode returns NULL when malloc fails for the finished script / code / symbols, and new Function then
// throws SyntaxError "invalid script" (xsRun.c). Real syntax errors carry a message ("missing expression", ...).
const isParserOom = (name, message) => name === "SyntaxError" && message === "invalid script";

/** {phase: "syntax" | "memory" | <phase>, name, message, line?}: line is the script line when the engine reports one */
export function errorInfo(e, phase) {
  const name = (e && e.name) || "Error";
  const message = String(e && e.message !== undefined ? e.message : e);
  if (e && e.memory) return memoryError(message, e.memory);
  if (isParserOom(name, message)) return memoryError("out of memory while compiling: the parser could not allocate the finished code (XS \"invalid script\")");
  const out = { phase: name === "SyntaxError" ? "syntax" : phase, name, message };
  const h = calibrate();
  const m = h >= 0 ? FRAME.exec(String(e && e.stack || "")) : null;
  if (m) { const line = Number(m[1] || m[2]) - h - BODY_LINES; if (line >= 1) out.line = line; }
  return out;
}

/**
 * memCheck(chars, what) (v94, optional): called before each compile (the job, then every library script it loads);
 * returns null, or {message, need, free, ...} to refuse that compile with a phase "memory" error.
 */
export function makeJobRunner({ DrawingRepl, printerDefaults, store = null, log = () => {}, now = Date.now, maxScript = 24576, memCheck = null }) {
  const refuse = (m) => { const e = new RangeError(m.message); e.memory = m; return e; };
  class DeviceRepl extends DrawingRepl {
    constructor(base) {
      super();
      this.base = base || {};
      this.queued = null;
      this.preview = null;
      this.ranDevice = new Set();
      this.consumeResult = false;   // v98: the job runner calls only result.print3D()
    }
    api() {
      const a = super.api();
      const self = this;
      // v107k: a plain-object p (old stream / downloadGcode / show3D scripts) also sits on job.printer; its own keys win
      const toPrinter = (p) => (p && typeof p === "object" ? printerDefaults({ ...self.base, ...p }) : printerDefaults(self.base));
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
      const m = memCheck && memCheck(text.length, "device script " + best);
      if (m) throw refuse(m);
      try {
        await repl.run(text, { scriptId: "device:" + best, scriptName: best, quiet: true });
      } catch (e) {
        const info = errorInfo(e, "runtime");
        if (info.phase === "memory") {   // stays a memory error (not "library"): the script itself is fine
          const { phase, name, message, ...rest } = info;
          throw refuse({ ...rest, message: message + ` (device script "${best}")`, script: best });
        }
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
    const m = memCheck && memCheck(script.length, "job");
    if (m) return { ok: false, error: memoryError(m.message, m), log: [], ms: now() - t0 };
    const repl = new DeviceRepl(job.printer);
    repl._import = importer(repl);
    try {
      await repl.run(script, { scriptId: "job", scriptName: "", quiet: false });
    } catch (e) {
      const error = e && e.deviceScript && !e.memory ? { phase: "library", name: e.name, message: e.message, script: e.deviceScript } : errorInfo(e, "runtime");
      return { ok: false, error, log: repl.log.slice(-20), ms: now() - t0 };
    }
    let pick = null;
    const res = repl.result;
    if (res && typeof res.print3D === "function") {
      // v98: the script returned {print3D, …}: the block comes from print3D(p); nothing else is called
      const printer = printerDefaults({ ...(job.printer || {}), ...(res.printer || {}) });
      try {
        pick = { block: await res.print3D(printer), printer, via: "print3D" };
      } catch (e) {
        return { ok: false, error: errorInfo(e, "runtime"), log: repl.log.slice(-20), ms: now() - t0 };
      }
    }
    pick = pick || repl.queued || repl.preview;
    const done = { log: repl.log.slice(-20), ms: now() - t0, devScripts: [...repl.ranDevice] };
    if (!pick) return { ok: false, error: { phase: "result", message: "the script printed nothing: return {print3D: (p) => block} or call stream(block, printer(...)) (or downloadGcode / show3D)" }, ...done };
    if (!pick.block || typeof pick.block.arcs !== "function") return { ok: false, error: { phase: "result", message: pick.via + ": not a block" }, ...done };
    return { ok: true, block: pick.block, printer: pick.printer, via: pick.via, ...done };
  }
  return { run };
}

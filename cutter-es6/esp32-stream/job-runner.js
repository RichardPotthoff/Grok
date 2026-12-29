/**
 * Print jobs from the app (v92): a drawing-REPL script compiled and run ON THE ESP32.
 *
 * The script is the same language as in the app (es6/drawing-repl.js DrawingRepl.run: an async function body
 * compiled with `new Function("load", "print", "ui", body)`). v107l: its only globals are load and print (print goes
 * to the console too); ui is undefined here. Library functions come from load() of the preloaded site libraries
 * ("blocks", "spoke", "gcode", "geom", "brickwork"; es6/site.js, frozen in flash), exactly as in the app.
 * What it prints: return {print3D(p) → block, printer?, …}; only print3D() is called (render3D / render2D / info are
 * for the app); p = printer(job.printer + result.printer).
 * load("Examples/...") runs the built-in Example (its text is in flash, es6/drawing-repl.js EXAMPLES); any other path
 * runs the saved device script of that name. Each loaded script runs once per job (the board restarts after a job).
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
    constructor() {
      super();
      this.hasUi = false;           // v107l: script bodies get ui = undefined; render hooks are never called
      this.consumeResult = false;   // v98: the job runner calls only result.print3D()
      this.source = async (key) => (store ? store.read(key) : undefined);
    }
    print(...args) {
      const line = super.print(...args);
      log("print: " + line);
      return line;
    }
    /** v94: refuse a loaded script's compile with numbers instead of a failed allocation (the job is checked in run) */
    compile(src, key) {
      if (key) {
        log(`job: load("${key}") (${src.length} B)`);
        const m = memCheck && memCheck(src.length, (key.startsWith("Examples/") ? "example " : "device script ") + key);
        if (m) throw refuse(m);
      }
      return super.compile(src, key);
    }
    loadError(e, key) {
      if (e && (e.loadPath || e.memory)) return e;
      const info = errorInfo(e, "runtime");
      if (info.phase === "memory") {   // stays a memory error (not "library"): the script itself is fine
        const { phase, name, message, ...rest } = info;
        return refuse({ ...rest, message: message + ` (script "${key}")`, script: key });
      }
      const err = new Error(`in "${key}"${info.line ? " line " + info.line : ""}: ${info.message}`);
      err.name = info.name;
      err.loadPath = key;
      return err;
    }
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
    const repl = new DeviceRepl();
    try {
      await repl.run(script, { scriptId: "job", scriptName: "" });
    } catch (e) {
      const error = e && e.loadPath && !e.memory ? { phase: "library", name: e.name, message: e.message, script: e.loadPath } : errorInfo(e, "runtime");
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
    // devScripts: the scripts the job loaded (device scripts and Examples), in load order
    const done = { log: repl.log.slice(-20), ms: now() - t0, devScripts: [...repl.modules.keys()] };
    if (!pick) return { ok: false, error: { phase: "result", message: "the script printed nothing: return {print3D: (p) => block, …}" }, ...done };
    if (!pick.block || typeof pick.block.arcs !== "function") return { ok: false, error: { phase: "result", message: pick.via + ": not a block" }, ...done };
    return { ok: true, block: pick.block, printer: pick.printer, via: pick.via, ...done };
  }
  return { run };
}

// v118e: XS keeps built-ins only when preloaded bytecode reads their names. The manifest's "strip"
// option can only remove built-ins or disable all stripping; it cannot exclude individual ones.
// Never called: the references only keep these built-ins for runtime-compiled user jobs.
// No module-level objects; automatic stripping of everything else stays enabled.
export function keepRuntimeBuiltins() {
  return [
    Math.pow, Math.exp, Math.expm1, Math.log, Math.log1p, Math.log2, Math.log10, Math.cbrt,
    Math.sinh, Math.cosh, Math.tanh, Math.asinh, Math.acosh, Math.atanh, Math.hypot,
    Math.trunc, Math.sign, Math.fround, Math.clz32, Math.imul,
    Number.prototype.toPrecision, Number.prototype.toExponential, Number.isInteger,
    String.prototype.padStart, String.prototype.padEnd, String.prototype.substring,
    String.prototype.replaceAll, String.prototype.lastIndexOf,
    Array.prototype.flat, Array.prototype.flatMap, Float64Array, Int32Array,
  ];
}

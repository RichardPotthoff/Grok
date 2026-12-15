/**
 * v93: the app's side of the esp32-stream board (esp32-stream/README.md "v92"): its flash script store (/scripts),
 * print jobs (POST /job) and /status. No DOM here (tested by esp32-stream/host/test-device-client.js with a fake fetch).
 *
 *   defaultBase(location)        the board's own origin when the app was served from it (http://10.0.0.39/app/), else ""
 *   normBase("10.0.0.39")        "http://10.0.0.39"
 *   makeDevice({fetch, base})    {status, list, read, save, remove, job, stop};
 *                                 rejects with a DeviceError
 *                                 (.unreachable for network errors / timeouts, .status and .body for HTTP errors)
 *   checkSyntax(src)             null, or {message, line?} (line only where the engine reports one: Safari, Firefox)
 *   deviceName(path)             a device-store name for an app script path ("my parts/duck v2" ok, "a:b" -> "a_b")
 *   formatJobError(error)        one line for the log
 *   statusView(status)           rows [{key, value, warn?}] for the Printer panel
 *   treeNodes(list, state)       file-tree nodes for the read-only Device folder
 *   v94: restartDone(s, bootId)  after a 202 "restarting to compile on a fresh heap": the job result once the board
 *                                is back (null while it is not), {ok, text} for the log
 *   v104: device.exchange({rx, maxLines})  POST /gcode/exchange (job sink "app" / "both")
 *   v104: runLoopback({device, sim, sink, ...})  feeds the board's lines into a PrinterSim (es6/printer-sim.js),
 *                                sends its ok replies back (sink "app"), steps it in (simulated) real time
 *   v107g: makeBoardLink({device, base, mode})  the progress traits as one model, by polling or the /sync WebSocket
 */
import { decode } from "./sync-schema.js";
export const DEVICE_KEY = "cutter.device";
export const JOB_KEY = "cutter.jobSettings";
export const DEVICE_DIR = "Device";

export function isDevicePath(name) {
  const n = String(name || "").replace(/\\/g, "/");
  return n === DEVICE_DIR || n.startsWith(DEVICE_DIR + "/");
}
export function defaultBase(loc) {
  if (!loc || !/^https?:$/.test(loc.protocol || "")) return "";
  return /^\/app(\/|$)/.test(loc.pathname || "") ? loc.origin : "";
}
export function normBase(s) {
  let b = String(s || "").trim();
  if (!b) return "";
  if (!/^https?:\x2f\x2f/i.test(b)) b = "http:" + "//" + b;   // \x2f: the bundler's comment stripper cuts at a slash pair
  return b.replace(/\/+$/, "");
}

export class DeviceError extends Error {
  constructor(message, extra) {
    super(message);
    this.name = "DeviceError";
    Object.assign(this, extra);
  }
}

export function makeDevice({ fetch, base, timeoutMs = 6000, pageProtocol = "" }) {
  const b = normBase(base);
  async function req(method, path, { body, type, timeout = timeoutMs } = {}) {
    if (!b) throw new DeviceError("no printer address (Printer panel → Address)", { unreachable: true });
    if (pageProtocol === "https:" && b.startsWith("http:"))
      throw new DeviceError("an https page cannot reach " + b + " (mixed content): open the app from " + b + "/app/", { unreachable: true });
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeout) : null;
    let r, data;
    try {
      r = await fetch(b + path, {
        method,
        body,
        headers: type ? { "content-type": type } : undefined,
        cache: "no-store",
        signal: ctl ? ctl.signal : undefined,
      });
      // v107c: the timeout also covers reading the body (v107 cleared it after the headers: a stalled body hung forever)
      const ct = (r.headers && r.headers.get && r.headers.get("content-type")) || "";
      data = /json/.test(ct) ? await r.json().catch(() => null) : await r.text();
      if (r.ok && /json/.test(ct) && data === null) throw new DeviceError("unreadable reply (not JSON) from " + b + path, { unreachable: true });
    } catch (e) {
      if (e instanceof DeviceError) throw e;
      throw new DeviceError(b + " unreachable" + (e && e.name === "AbortError" ? " (timeout)" : ""), { unreachable: true, cause: e });
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!r.ok) {
      const msg = data && typeof data === "object" && data.error
        ? (typeof data.error === "string" ? data.error : formatJobError(data.error))
        : "HTTP " + r.status;
      throw new DeviceError(msg, { status: r.status, body: data });
    }
    return data;
  }
  const enc = (name) => "/scripts/" + encodeURIComponent(name) + ".js";
  return {
    base: b,
    status: () => req("GET", "/status", { timeout: 4000 }),
    progress: () => req("GET", "/progress", { timeout: 4000 }),   // v107f: {hash, state, mode, lines, acks} (small)
    list: () => req("GET", "/scripts"),
    read: (name) => req("GET", enc(name)),
    save: (name, text) => req("PUT", enc(name), { body: text, type: "text/javascript" }),
    remove: (name) => req("DELETE", enc(name)),
    /** resolves with the job reply ({ok: true, ...}); a script error rejects with .body = {ok: false, error, log} */
    job: (job) => req("POST", "/job", { body: JSON.stringify(job), type: "application/json", timeout: 60000 }),
    stop: () => req("GET", "/stop"),
    /** v104: {rx?: string[], maxLines?} -> {ok, sink, state, done, lines, dropped?, stats: {lines, bytes, fnv, inflight}} */
    exchange: (body) => req("POST", "/gcode/exchange", { body: JSON.stringify(body || {}), type: "application/json", timeout: 8000 }),
  };
}

let syntaxOffset;
function lineOf(e) {
  const l = e && (e.line ?? e.lineNumber);
  return typeof l === "number" ? l : undefined;
}
const wrap = (src) => '"use strict";\nreturn (async () => {\n' + src + "\n})();\n";
export function checkSyntax(src) {
  if (syntaxOffset === undefined) {
    try { new Function(wrap("\n\n);")); } catch (e) { const l = lineOf(e); syntaxOffset = l === undefined ? null : l - 3; }
  }
  try {
    new Function(wrap(String(src)));
    return null;
  } catch (e) {
    if (!(e instanceof SyntaxError)) return null;
    const l = lineOf(e);
    return { message: e.message, line: l !== undefined && syntaxOffset !== null ? l - syntaxOffset : undefined };
  }
}

export function restartDone(s, bootId) {
  if (!s || !s.bootId || s.bootId === bootId) return null;
  const job = s.job || {};
  if (job.compiling || !job.last) return null;
  const last = job.last;
  if (!last.ok) return { ok: false, text: "after the restart: " + formatJobError(last.error) };
  return { ok: true, text: "after the restart: job " + last.id + " compiled in " + last.ms + " ms (" + last.cursor + ")" + (s.state === "running" ? ", printing" : ", loaded") };
}

export function deviceName(path) {
  const parts = String(path || "").replace(/\\/g, "/").replace(/\.js$/i, "").split("/")
    .map((p) => p.replace(/[^A-Za-z0-9 _.\-]/g, "_").trim().replace(/^\.+$/, "_"))
    .filter(Boolean);
  if (parts[0] === DEVICE_DIR) parts.shift();
  return parts.join("/").slice(0, 64);
}

export function formatJobError(err) {
  if (!err) return "";
  if (typeof err === "string") return err;
  const where = err.phase === "library" && err.script ? " in device script " + err.script : "";
  const line = err.line ? " line " + err.line : "";
  return (err.phase || "error") + " error" + where + line + ": " + (err.message || "");
}

const kb = (n) => (typeof n === "number" && n >= 0 ? (n / 1024).toFixed(1) + " KB" : "–");
export function statusView(s) {
  if (!s || typeof s !== "object") return [];
  const rows = [];
  const add = (key, value, warn) => rows.push(warn ? { key, value: String(value), warn: true } : { key, value: String(value) });
  const job = s.job || {};
  const running = s.state === "running";
  add("state", s.state + (s.mode && s.state !== "idle" ? " (" + s.mode + (s.inflight ? ", " + s.inflight + " in flight" : "") + ")" : ""), s.state === "stopped");
  const name = running || s.state === "done" || s.state === "stopped" ? job.streaming && job.streaming.name : job.loaded && job.loaded.name;
  if (name) add(running ? "printing" : s.state === "idle" ? "loaded" : "job", name);
  if (job.compiling) add("compiling", job.compiling);
  if (s.state !== "idle") {
    const expect = job.loaded && job.loaded.expect;
    const pct = expect && expect.lines ? " · " + Math.min(100, (100 * s.lines) / expect.lines).toFixed(1) + "%" : "";
    add("progress", (s.lines || 0).toLocaleString("en-US") + " lines · " + kb(s.bytes) + " · z " + (s.z ?? "–") + " mm" + pct);
    add("acks", (s.acks || 0).toLocaleString("en-US") + (s.missingAcks ? " (" + s.missingAcks + " missing)" : ""), !!s.missingAcks);
    if (s.elapsedMs) add("time", (s.elapsedMs / 1000).toFixed(0) + " s · " + (s.linesPerSec || 0) + " lines/s");
    if (s.fnv) add("checksum", s.fnv);
  }
  const w = s.wifi || {};
  add("wifi", (w.state || "?") + (w.ssid ? " " + w.ssid : "") + (w.ip ? " " + w.ip : "") + (w.rssi ? " " + w.rssi + " dBm" : ""), w.state && w.state !== "up");
  const m = s.memdiag || {};
  if (m.free >= 0) add("heap", kb(m.free) + " free · largest " + kb(m.largest) + " · min " + kb(m.minFree) + (m.xs ? " · xs " + kb(m.xs.slotHeld + m.xs.chunkHeld) : "") + (m.stackFree >= 0 ? " · stack " + kb(m.stackFree) + " spare" : ""), m.free < 32768);
  else if (s.heap) add("heap", "xs chunk " + kb(s.heap.chunk) + " · slot " + kb(s.heap.slot));
  const last = job.last;
  if (last) {
    if (last.pending) add("last job", last.name + ": restarting to compile on a fresh heap …", true);
    else if (last.ok) add("last job", last.name + " ✓ " + last.ms + " ms" + (last.cursor ? " · " + last.cursor : "") + (last.mem && last.mem.peakExtra >= 0 ? " · compile +" + kb(last.mem.peakExtra) : ""));
    else add("last job", last.name + ": " + formatJobError(last.error), true);
  }
  if (s.warning) add("warning", s.warning, true);
  if (s.writeErrors) add("uart", s.writeErrors + " write errors: " + (s.lastWriteError || ""), true);
  return rows;
}

/** nodes for the anyui Tree: the Device branch, its sub-folders, and leaves "dev:<name>" (or one "dev:!" hint leaf) */
export function treeNodes(list, state) {
  const nodes = [{ id: DEVICE_DIR, parent: "", label: DEVICE_DIR, kind: "branch" }];
  if (!list) {
    nodes.push({ id: "dev:!", parent: DEVICE_DIR, label: state || "tap to connect", kind: "leaf" });
    return nodes;
  }
  const seen = new Set();
  for (const e of list) {
    const parts = e.name.split("/");
    let parent = DEVICE_DIR;
    for (let k = 0; k < parts.length - 1; k++) {
      const id = DEVICE_DIR + "/" + parts.slice(0, k + 1).join("/");
      if (!seen.has(id)) { seen.add(id); nodes.push({ id, parent, label: parts[k], kind: "branch" }); }
      parent = id;
    }
    nodes.push({ id: "dev:" + e.name, parent, label: parts[parts.length - 1], kind: "leaf" });
  }
  if (!list.length) nodes.push({ id: "dev:!", parent: DEVICE_DIR, label: "(empty: Save to device)", kind: "leaf" });
  return nodes;
}

/**
 * v104: the app end of an ESP32 job with sink "app" (loopback) or "both" (mirror). Polls POST /gcode/exchange,
 * feeds the lines into sim (a PrinterSim), and, for "app", returns the sim's replies ("ok", "ok T:..") in the next
 * request, so the board's paced inflight window waits for the simulated printer like for a real one.
 * The sim is stepped by real time x speed() (speed 0 = as fast as the board sends: runUntilIdle each round).
 *   const lb = runLoopback({ device, sim, sink: "app", speed: () => 20, onState(s, r), onEnd(info) });
 *   lb.stop();   lb.done (a promise, never rejects: onEnd always runs)
 * Needs sim.onReply to be routed here: runLoopback sets it (a previous onReply is still called).
 * now / sleep can be replaced (tests).
 * v107c: nothing stops silently any more (v107: an exception in the loop rejected the unobserved promise, a request that never
 * settled hung it; either way the board waited for acks until "stuck: no ack for 60 s"):
 *   exchangeTimeoutMs  each POST /gcode/exchange is also raced against this timer (iOS Safari can leave a fetch pending)
 *   onRetry(err, n)    a failed / unreadable / timed out exchange; retried (oks kept) up to `retries` times, then onError + end
 *   onStall(s, why)    watchdog: no exchange finished and the sim did not move for stallMs (why: pending request, sim not taking lines,
 *                      page hidden, ...); repeats every stallMs while the stall lasts
 */
export function runLoopback({ device, sim, sink = "app", speed = () => 1, maxLines = 32, intervalMs = 40,
  now = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onState = null, onEnd = null, onError = null,
  onRetry = null, onStall = null, stallMs = 15000, exchangeTimeoutMs = 12000, retries = 5 }) {
  const rx = [];
  const backlog = []; // lines the sim's receive queue did not take yet
  const prev = sim.onReply;
  sim.onReply = (t) => { if (sink === "app") rx.push(t); if (prev) prev(t); };
  let stopped = false, finished = false, rounds = 0, errors = 0, last = null;
  let reqSince = null, progressAt = now(), warnAt = 0, simKey = "";
  let t = now();
  const step = () => {
    const t1 = now();
    const sp = Number(speed()) || 0;
    if (sp > 0) sim.step(((t1 - t) / 1000) * sp);
    else sim.runUntilIdle(3600);
    t = t1;
    while (backlog.length && sim.feedLine(backlog[0])) backlog.shift();
  };
  /** one POST /gcode/exchange: a reply object, or an Error (also when the fetch never settles or the body is not JSON) */
  const exchangeOnce = (batch) => {
    let timer;
    const limit = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("no reply from the board for " + Math.round(exchangeTimeoutMs / 1000) + " s")), exchangeTimeoutMs); });
    return Promise.race([device.exchange({ rx: batch, maxLines }), limit]).then((r) => {
      if (!r || typeof r !== "object" || (r.lines !== undefined && !Array.isArray(r.lines))) throw new Error("unreadable reply from the board");
      return r;
    }).finally(() => clearTimeout(timer));
  };
  const loop = async () => {
    for (;;) {
      if (stopped) return { stopped: true, rounds, last };
      step();
      let r;
      // v105: the ok replies leave rx only after the exchange succeeded (a failed request keeps them for the retry;
      // v104 dropped them, the board then waited for 32 acks until its 60 s watchdog said "stuck")
      const batch = sink === "app" ? rx.slice() : [];
      try {
        reqSince = now();
        r = await exchangeOnce(batch);
        reqSince = null;
        if (batch.length) rx.splice(0, batch.length);
        errors = 0;
      } catch (e) {
        reqSince = null;
        if (++errors >= retries) { if (onError) onError(e); return { error: e, rounds, last }; }
        if (onRetry) onRetry(e, errors);
        await sleep(500);
        continue;
      }
      rounds++;
      progressAt = now();
      last = r;
      for (const l of r.lines || []) {
        if (backlog.length || !sim.feedLine(l)) backlog.push(l);
      }
      step();
      if (onState) onState(sim.getState(), r);
      const over = r.done && !(r.lines && r.lines.length) && !backlog.length;
      if (over) {
        // let the sim finish what it holds (real time x speed), then report
        while (!stopped && !sim.isIdle()) { await sleep(intervalMs); step(); if (onState) onState(sim.getState(), r); }
        return { done: true, rounds, last };
      }
      if (!(r.lines && r.lines.length) && !rx.length) await sleep(intervalMs * 2);
      else if (Number(speed()) > 0) await sleep(intervalMs);
    }
  };
  // watchdog: a loop that hangs cannot report itself, so this runs on its own timer
  const why = () => {
    if (reqSince !== null) return "waiting " + Math.round((now() - reqSince) / 1000) + " s for the board's reply to POST /gcode/exchange";
    let s = null;
    try { s = sim.getState(); } catch (e) { /* reported below */ }
    if (backlog.length) return "the simulated printer takes no lines: " + backlog.length + " waiting" + (s ? ", buffer " + s.bufferUsed + "/" + s.bufferSize + (s.blocked ? ", wait " + s.blocked : "") : "");
    if (typeof document !== "undefined" && document.hidden) return "the page is hidden (the browser pauses timers)";
    return "no exchange finished";
  };
  const watch = () => {
    if (stopped || finished) return;
    const t1 = now();
    const key = sim.linesReceived + ":" + sim.moveIndex;
    if (key !== simKey) { simKey = key; progressAt = t1; return; }
    if (t1 - progressAt >= stallMs && t1 - warnAt >= stallMs) {
      warnAt = t1;
      if (onStall) onStall(Math.round((t1 - progressAt) / 1000), why());
    }
  };
  const wd = typeof setInterval === "function" && stallMs > 0 ? setInterval(watch, Math.max(10, Math.min(1000, stallMs >> 2))) : null;
  const done = loop()
    .catch((e) => ({ error: e, rounds, last }))
    .then((info) => {
      finished = true;
      if (wd !== null) clearInterval(wd);
      sim.onReply = prev;
      if (onEnd) onEnd(info);
      return info;
    });
  return { stop() { stopped = true; }, done, get rounds() { return rounds; } };
}

// ---- v107g: the board link, one model for the progress traits (sync modes, esp32-stream/README.md "v107g") ----------
export const SYNC_KEY = "cutter.syncMode";
export const SYNC_MODES = ["poll", "lean", "ws-json", "ws-bin"];
/**
 * makeBoardLink({device, base, mode, WebSocket?, doc?})  an anywidget-like model of the board's progress traits
 * (es6/sync-schema.js: hash, state, mode, lines, acks, bytes, z, free, name), however they arrive:
 *   "poll"     GET /progress every 2 s (v107f; the Printer panel keeps polling /status itself)
 *   "lean"     GET /progress every 10 s, none while the page is hidden (one poll at once when it is visible again)
 *   "ws-json"  one WebSocket ws://<board>/sync: all traits on connect, then the changed ones as JSON text
 *   "ws-bin"   the same, ws://<board>/sync?bin=1: numeric traits as binary frames [id u8][value]
 * link.get(name), link.traits() (a copy), link.on("change", fn(names)) / link.on("error", fn(err)), link.off(...),
 * link.setActive(on) (polls / connects only while on), link.close(). link.mode, link.pushes (= not "poll": the Printer
 * panel shows these traits instead of fetching /status while a job runs).
 */
export function makeBoardLink({ device, base, mode, WebSocket = globalThis.WebSocket, doc = globalThis.document }) {
  mode = SYNC_MODES.includes(mode) ? mode : "poll";
  const state = {};
  const fns = { change: new Set(), error: new Set() };
  let active = false, closed = false, timer = null, busy = false, ws = null, retry = null;
  const emit = (ev, arg) => { for (const f of [...fns[ev]]) { try { f(arg); } catch (e) { /* a listener's error is its own */ } } };
  function merge(o) {
    const names = [];
    for (const k of Object.keys(o)) if (state[k] !== o[k]) { state[k] = o[k]; names.push(k); }
    if (names.length) emit("change", names);
  }
  const hidden = () => !!(doc && doc.hidden);
  async function poll() {
    timer = null;
    if (!active || closed || busy) return;
    if (mode === "lean" && hidden()) return; // resumed by visibilitychange
    busy = true;
    try { const s = await device.progress(); if (active && !closed) merge(s); }
    catch (err) { if (active && !closed) emit("error", err); }
    finally { busy = false; }
    if (active && !closed && !timer) timer = setTimeout(poll, mode === "lean" ? 10000 : 2000);
  }
  function connect() {
    retry = null;
    if (!active || closed || ws || !WebSocket) return;
    const url = normBase(base).replace(/^http/, "ws") + "/sync" + (mode === "ws-bin" ? "?bin=1" : "");
    let sock;
    try { sock = new WebSocket(url); } catch (err) { emit("error", err); return; }
    ws = sock;
    sock.binaryType = "arraybuffer";
    sock.onmessage = (e) => {
      if (ws !== sock) return;
      try { merge(typeof e.data === "string" ? JSON.parse(e.data) : decode(new DataView(e.data))); }
      catch (err) { emit("error", err); }
    };
    const gone = () => {
      if (ws !== sock) return;
      ws = null;
      emit("error", new DeviceError("sync WebSocket closed", { unreachable: true }));
      if (active && !closed && !retry) retry = setTimeout(connect, 3000);
    };
    sock.onclose = gone;
    sock.onerror = gone;
  }
  function onVisible() {
    if (hidden() || !active || closed) return;
    if (mode === "lean" && !timer && !busy) poll();
    if (mode.startsWith("ws") && !ws && !retry) connect();
  }
  if (doc && doc.addEventListener) doc.addEventListener("visibilitychange", onVisible);
  function stop() {
    if (timer) clearTimeout(timer);
    if (retry) clearTimeout(retry);
    timer = retry = null;
    if (ws) { const s = ws; ws = null; try { s.close(); } catch (e) { /* already closed */ } }
  }
  return {
    mode,
    pushes: mode !== "poll",
    get: (k) => state[k],
    traits: () => ({ ...state }),
    on(ev, f) { fns[ev].add(f); },
    off(ev, f) { fns[ev].delete(f); },
    setActive(on) {
      on = !!on && !closed;
      if (on === active) return;
      active = on;
      if (!on) { stop(); return; }
      if (mode.startsWith("ws")) connect();
      else poll();
    },
    close() {
      closed = true;
      active = false;
      stop();
      if (doc && doc.removeEventListener) doc.removeEventListener("visibilitychange", onVisible);
    },
  };
}


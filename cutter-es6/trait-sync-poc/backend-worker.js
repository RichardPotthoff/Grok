// SIMULATED BACK END. Runs in its own Web Worker and talks to the page only through postMessage,
// using the same message kinds as the Node/websocket version of this POC:
//   in : hello, update_state, backend_set, custom{cmd}
//   out: state, update_state, ack, log, backend_view
// It holds its own copy of the traits { scripts, active }, generates its own G-code with the same
// DrawingRepl + gcodeLines() code, and keeps a SIMULATED serial log. It stands in for e.g. an ESP32 running XS.
import { EXAMPLES } from "../es6/drawing-repl.js";
import { generate, excerpt, sha256Hex } from "./gcode-job.js";

const seed = () => ({
  scripts: Object.entries(EXAMPLES).map(([name, text]) => ({ id: "ex:" + name.split("/").pop(), name, text })),
  active: "ex:spokeCam",
});
let state = seed();
let rev = 0;
const enc = new TextEncoder();
const hashTraits = () => sha256Hex(enc.encode(JSON.stringify(state))).slice(0, 12);

let cur = { key: "", res: null };
const serial = [];
const slog = (t) => { serial.push(new Date().toTimeString().slice(0, 8) + " " + t); if (serial.length > 300) serial.splice(0, serial.length - 300); };
async function gcodeForActive() {
  const sc = state.scripts.find((s) => s.id === state.active);
  if (!sc) return { ok: false, name: "", error: "no active script", text: "", count: 0, bytes: 0, sha: "", via: "", ms: 0 };
  const key = sc.id + "\0" + sc.name + "\0" + sc.text;
  if (cur.key === key && cur.res) return cur.res;
  const res = await generate(sc.text, sc.name);
  res.scriptId = sc.id;
  cur = { key, res };
  return res;
}
const out = (m) => postMessage(m);
const note = (text) => out({ method: "log", text });

async function backendView() {
  const g = await gcodeForActive();
  out({
    method: "backend_view", rev, traitsHash: hashTraits(), state,
    gcode: { ok: g.ok, name: g.name, scriptId: g.scriptId, via: g.via, count: g.count, bytes: g.bytes, sha: g.sha, ms: g.ms, error: g.error, excerpt: g.ok ? excerpt(g.text) : "" },
    gcodeText: g.ok ? g.text : "",
    serial,
  });
}
let viewTimer = null;
const scheduleView = () => { clearTimeout(viewTimer); viewTimer = setTimeout(() => backendView().catch(console.error), 60); };

function applyChanges(changes) {
  let changed = false;
  if (Array.isArray(changes.scripts)) {
    const next = changes.scripts.filter((s) => s && typeof s.id === "string" && typeof s.name === "string" && typeof s.text === "string").map((s) => ({ id: s.id, name: s.name, text: s.text }));
    if (JSON.stringify(next) !== JSON.stringify(state.scripts)) { state.scripts = next; changed = true; }
  }
  if (typeof changes.active === "string" && changes.active !== state.active) { state.active = changes.active; changed = true; }
  if (!state.scripts.some((s) => s.id === state.active) && state.scripts.length) { state.active = state.scripts[0].id; changed = true; }
  return changed;
}
const summary = (c) => Object.keys(c).map((k) => (k === "scripts" ? `scripts[${c.scripts.length}]` : `${k}=${c[k]}`)).join(", ");

async function onMessage(m) {
  if (m.method === "update_state" && m.state) {
    // front end -> backend. Apply and ack. (Only one front end here, so nothing is relayed, and nothing is ever echoed back.)
    const changed = applyChanges(m.state);
    if (changed) { rev++; }
    out({ method: "ack", msg_id: m.msg_id, rev, changed });
    note(`backend: applied update_state from front end (${summary(m.state)}) → rev ${rev}${changed ? "" : " (no change)"}`);
    scheduleView();
  } else if (m.method === "backend_set" && m.state) {
    // Simulates the backend changing a trait on its own; pushed to the front end.
    const changed = applyChanges(m.state);
    if (changed) { rev++; out({ method: "update_state", state: m.state, rev, origin: "backend" }); }
    note(`backend: changed its own traits (${summary(m.state)}) → rev ${rev}; pushed to front end${changed ? "" : " (no change)"}`);
    scheduleView();
  } else if (m.method === "custom" && m.content) {
    const cmd = m.content.cmd;
    if (cmd === "send_to_printer") {
      const g = await gcodeForActive();
      if (!g.ok) slog("ERROR cannot send: " + g.error);
      else {
        const lines = g.text.split("\n"); if (lines[lines.length - 1] === "") lines.pop();
        slog(`open /dev/ttyACM0 @115200 8N1   [SIMULATED – no hardware, nothing is written anywhere]`);
        slog(`job "${g.name}" (${g.via}): ${lines.length} lines, ${g.bytes} bytes, sha256 ${g.sha.slice(0, 12)}`);
        for (const l of lines.slice(0, 5)) slog("TX> " + l.replace(/\n/g, "\\n"));
        if (lines.length > 8) slog(`TX> … ${lines.length - 8} more lines (not listed) …`);
        for (const l of lines.slice(Math.max(5, lines.length - 3))) slog("TX> " + l.replace(/\n/g, "\\n"));
        slog(`done: would take ≈ ${(g.bytes * 10 / 115200).toFixed(0)} s on the wire at 115200 baud; close port`);
      }
      note("backend: custom message send_to_printer (simulated serial)");
    } else if (cmd === "clear_serial") { serial.length = 0; note("backend: serial log cleared"); }
    else if (cmd === "reset") {
      state = seed(); rev++; cur = { key: "", res: null };
      out({ method: "update_state", state, rev, origin: "backend" });
      note("backend: reset to built-in EXAMPLES; pushed to front end");
    }
    scheduleView();
  } else if (m.method === "hello") {
    out({ method: "state", state, rev });
    note(`backend: front end connected (simulated link); sent full state rev ${rev}`);
    await backendView();
  }
}
onmessage = (e) => { onMessage(e.data).catch((err) => note("backend ERROR: " + (err && err.message ? err.message : err))); };
postMessage({ method: "ready" });

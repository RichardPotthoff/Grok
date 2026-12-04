import { EXAMPLES } from "../es6/drawing-repl.js";
import { sha256Hex } from "./gcode-job.js";
import { TraitModel } from "./model.js";

const $ = (s) => document.querySelector(s);
const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (k === "text") e.textContent = v; else e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) e.append(c);
  return e;
};
const enc = new TextEncoder();
const seedScripts = () => Object.entries(EXAMPLES).map(([name, text]) => ({ id: "ex:" + name.split("/").pop(), name, text }));
const fmtBytes = (n) => (n < 1024 ? n + " B" : (n / 1024).toFixed(1) + " KB");

// ---------------- simulated bridge: postMessage to the backend Web Worker (stand-in for the websocket) ----------------
let bw = null, connected = false, serverRev = 0, msgSeq = 0;
const logLines = [];
function logMsg(dir, m, size) {
  const t = new Date().toTimeString().slice(0, 8);
  let s = m.method;
  if (m.state) s += " {" + Object.keys(m.state).map((k) => (k === "scripts" ? `scripts[${m.state.scripts.length}]` : `${k}=${m.state[k]}`)).join(", ") + "}";
  if (m.content) s += " " + JSON.stringify(m.content);
  if (m.rev != null) s += " rev=" + m.rev;
  if (m.origin) s += " origin=" + m.origin;
  if (m.method === "backend_view") s += ` gcode=${m.gcode.ok ? m.gcode.count + " strings sha " + m.gcode.sha.slice(0, 8) : "error"} serialLines=${m.serial.length}`;
  if (m.method === "log") s = "log: " + m.text;
  if (m.method === "ack") s += ` msg_id=${m.msg_id} changed=${m.changed}`;
  logLines.unshift(`${t} ${dir} ${s}${size > 400 ? "  (" + fmtBytes(size) + ")" : ""}`);
  if (logLines.length > 80) logLines.length = 80;
  $("#msglog").textContent = logLines.join("\n");
}
const sizeOf = (m) => JSON.stringify(m, (k, v) => (k === "gcodeText" ? undefined : v)).length;
function wsSend(m) {
  if (!bw || !connected) { logLines.unshift("— backend not ready, not sent: " + m.method); return false; }
  m.msg_id = ++msgSeq; logMsg("→ FE→BE", m, sizeOf(m)); bw.postMessage(JSON.parse(JSON.stringify(m))); return true;
}
function connect() {
  try { bw = new Worker("backend-worker.js", { type: "module" }); }
  catch (e) { $("#status").textContent = "Cannot start the simulated backend (module Web Worker unsupported): " + e.message; return; }
  bw.onerror = (e) => { connected = false; $("#status").textContent = "Backend worker error: " + (e.message || "failed to load"); };
  bw.onmessage = (ev) => {
    const m = ev.data;
    if (m.method === "ready") { connected = true; wsSend({ method: "hello" }); renderAll(); return; }
    logMsg("← BE→FE", m, sizeOf(m));
    if (m.method === "state") { serverRev = m.rev; model.apply_remote({ scripts: m.state.scripts, active: m.state.active }); }
    else if (m.method === "update_state") { serverRev = m.rev; model.apply_remote(m.state); }
    else if (m.method === "backend_view") {
      bv = m; serverRev = m.rev;
      if (beBlobUrl) URL.revokeObjectURL(beBlobUrl);
      beBlobUrl = m.gcode.ok ? URL.createObjectURL(new Blob([m.gcodeText], { type: "text/plain" })) : null;
      renderBackend(); renderMatch();
    }
    renderStatus();
  };
}

// ---------------- the front end model ----------------
const model = new TraitModel({ scripts: seedScripts(), active: "ex:spokeCam" }, (m) => wsSend(m));
let bv = null, beBlobUrl = null; // last backend_view from server (the backend's own copy + its gcode summary)
let feG = null, feSeq = 0, feBusy = false, feBlobUrl = null, feTimer = null;

// G-code in a module worker (keeps the UI responsive), fallback to main thread.
let worker = null, workerFailed = false;
try { worker = new Worker("worker.js", { type: "module" }); worker.onmessage = (e) => gotFe(e.data); worker.onerror = () => { workerFailed = true; worker = null; runFront(); }; } catch { workerFailed = true; }
function activeScript() { return model.get("scripts").find((s) => s.id === model.get("active")); }
function runFront() {
  clearTimeout(feTimer);
  feTimer = setTimeout(async () => {
    const sc = activeScript(); if (!sc) return;
    const seq = ++feSeq; feBusy = true; renderFront();
    if (worker) worker.postMessage({ seq, src: sc.text, name: sc.name, id: sc.id });
    else { const { generate } = await import("./gcode-job.js"); gotFe({ seq, r: await generate(sc.text, sc.name) }); }
  }, 80);
}
function gotFe({ seq, r }) {
  if (seq !== feSeq) return;
  const sc = activeScript(); r.scriptId = sc ? sc.id : "";
  feG = r; feBusy = false;
  if (feBlobUrl) URL.revokeObjectURL(feBlobUrl);
  feBlobUrl = r.ok ? URL.createObjectURL(new Blob([r.text], { type: "text/plain" })) : null;
  renderFront(); renderMatch();
}
function excerptOf(text) { const l = text.split("\n"); if (l[l.length - 1] === "") l.pop(); return l.length <= 10 ? l.join("\n") : l.slice(0, 6).join("\n") + `\n… (${l.length - 9} more lines) …\n` + l.slice(-3).join("\n"); }
model.on("change:scripts", () => { renderFront(); renderMatch(); });
model.on("change:active", () => { feG = null; renderFront(); renderMatch(); runFront(); });
model.on("change:scripts", () => runFront());

// ---------------- generic side panel ----------------
function folderOf(n) { const i = n.lastIndexOf("/"); return i < 0 ? "(root)" : n.slice(0, i + 1); }
function makeSide(root, cfg) {
  const files = h("div", { class: "files" });
  const nameIn = h("input", { type: "text", autocapitalize: "off", autocorrect: "off", style: "width:100%;font-size:16px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);margin-top:8px" });
  const ta = h("textarea", { spellcheck: "false", autocapitalize: "off", autocorrect: "off", autocomplete: "off" });
  const dirtyEl = h("span", { class: "dirty" });
  const saveBtn = h("button", { class: "act primary", text: cfg.saveLabel });
  const revertBtn = h("button", { class: "act", text: "Revert" });
  const newBtn = h("button", { class: "act", text: "+ New script" });
  const delBtn = h("button", { class: "act", text: "Delete" });
  const stats = h("dl", { class: "stats" });
  const pre = h("pre");
  const extra = h("div");
  root.append(h("h2", {}, cfg.title, " ", h("small", { text: cfg.sub })), files, nameIn, ta,
    h("div", { class: "bar" }, saveBtn, revertBtn, newBtn, delBtn, dirtyEl), stats, pre, extra);
  const S = { root, extra, loadedId: null, loadedName: "", loadedText: "", drafts: {}, data: null };
  const isDirty = () => ta.value !== S.loadedText || nameIn.value !== S.loadedName;
  const checkDirty = () => {
    const sc = S.data && S.data.scripts.find((x) => x.id === S.data.active);
    const remoteChanged = sc && S.loadedId === sc.id && (sc.text !== S.loadedText || sc.name !== S.loadedName);
    dirtyEl.textContent = isDirty() ? (remoteChanged ? "⚠ unsaved draft, and the other side changed this script (Revert to take theirs)" : "● unsaved changes") : "";
  };
  ta.addEventListener("input", checkDirty); nameIn.addEventListener("input", checkDirty);
  const stash = () => { if (S.loadedId && isDirty()) S.drafts[S.loadedId] = { name: nameIn.value, text: ta.value }; else if (S.loadedId) delete S.drafts[S.loadedId]; };
  saveBtn.onclick = () => { const id = S.loadedId; if (!id) return; delete S.drafts[id]; const nm = nameIn.value.trim() || "untitled"; S.loadedName = nm; S.loadedText = ta.value; cfg.onSave(id, nm, ta.value); };
  revertBtn.onclick = () => { delete S.drafts[S.loadedId]; S.loadedId = null; S.update(S.data, S.info); };
  newBtn.onclick = () => { stash(); cfg.onNew(); };
  delBtn.onclick = () => { if (S.data.scripts.length > 1 && confirm("Delete " + nameIn.value + "?")) cfg.onDelete(S.loadedId); };
  S.update = (data, info) => {
    S.data = data; S.info = info; if (!data) return;
    const sorted = [...data.scripts].sort((a, b) => a.name.localeCompare(b.name));
    files.replaceChildren();
    let lastF = null;
    for (const sc of sorted) {
      const f = folderOf(sc.name);
      if (f !== lastF) { files.append(h("div", { class: "folder", text: f })); lastF = f; }
      files.append(h("button", { class: sc.id === data.active ? "sel" : "", text: sc.name.slice(f === "(root)" ? 0 : f.length), onclick: () => { stash(); cfg.onSelect(sc.id); } }));
    }
    const sc = data.scripts.find((x) => x.id === data.active);
    if (sc && (S.loadedId !== sc.id || !isDirty())) {
      if (S.loadedId !== sc.id) stash();
      const d = S.drafts[sc.id];
      S.loadedId = sc.id; S.loadedName = sc.name; S.loadedText = sc.text;
      nameIn.value = d ? d.name : sc.name; ta.value = d ? d.text : sc.text;
    }
    const off = cfg.needsLink && !connected;
    saveBtn.disabled = newBtn.disabled = delBtn.disabled = off;
    checkDirty();
    stats.replaceChildren();
    const row = (k, v, cls) => { stats.append(h("dt", { text: k }), h("dd", { class: cls || "", text: v })); };
    if (!info) { row("G-code", "waiting…"); pre.textContent = ""; }
    else if (info.busy) { row("G-code", "computing…"); }
    else if (!info.ok) { row("Script", sc ? sc.name : "?"); row("G-code", info.error, "err"); pre.textContent = ""; }
    else {
      row("Script", info.name + "  (G-code from " + info.via + ")");
      row("G-code strings", String(info.count));
      row("Byte length", info.bytes.toLocaleString() + " bytes");
      row("sha256", info.sha.slice(0, 16) + "…");
      row("Generated in", info.ms + " ms");
      pre.textContent = info.excerpt;
    }
  };
  return S;
}

const fe = makeSide($("#fe"), {
  title: "Front end", sub: "browser (this page) · worker runs DrawingRepl", saveLabel: "Save & sync →", needsLink: true,
  onSelect: (id) => { model.set("active", id); model.save_changes(); },
  onSave: (id, name, text) => { model.set("scripts", model.get("scripts").map((s) => (s.id === id ? { id, name, text } : s))); model.save_changes(); },
  onNew: () => { const n = model.get("scripts").filter((s) => s.name.startsWith("User/")).length + 1; const id = "u:" + Date.now().toString(36); const text = `// new script – make a path and show() it\nshow(seq(seg(20, 0), turn(90), seg(20, 0), turn(90)));\n`; model.set("scripts", [...model.get("scripts"), { id, name: "User/script" + n, text }]); model.set("active", id); model.save_changes(); },
  onDelete: (id) => { model.set("scripts", model.get("scripts").filter((s) => s.id !== id)); model.set("active", model.get("scripts")[0].id); model.save_changes(); },
});
const be = makeSide($("#be"), {
  title: "Back end", sub: "simulated: its own Web Worker holds the traits (stand-in for ESP32/XS)", saveLabel: "← Save on backend", needsLink: true,
  onSelect: (id) => wsSend({ method: "backend_set", state: { active: id } }),
  onSave: (id, name, text) => wsSend({ method: "backend_set", state: { scripts: bv.state.scripts.map((s) => (s.id === id ? { id, name, text } : s)) } }),
  onNew: () => { const n = bv.state.scripts.filter((s) => s.name.startsWith("User/")).length + 1; const id = "u:" + Date.now().toString(36); wsSend({ method: "backend_set", state: { scripts: [...bv.state.scripts, { id, name: "User/backend" + n, text: `// created on the backend\nshow(seq(seg(30, 0), turn(120), seg(30, 0), turn(120), seg(30, 0), turn(120)));\n` }], active: id } }); },
  onDelete: (id) => { const l = bv.state.scripts.filter((s) => s.id !== id); wsSend({ method: "backend_set", state: { scripts: l, active: l[0].id } }); },
});

// front-end extras: download
const dl = h("a", { class: "act primary", text: "Download front-end G-code", href: "#" });
fe.extra.append(h("div", { class: "bar" }, dl), h("div", { class: "hint", text: "Preview/G-code made in your browser from the front end's copy of the script." }));
// backend extras: simulated serial
const sendBtn = h("button", { class: "act primary", text: "Send to printer (serial) – simulated", onclick: () => wsSend({ method: "custom", content: { cmd: "send_to_printer" } }) });
const clrBtn = h("button", { class: "act", text: "Clear serial log", onclick: () => wsSend({ method: "custom", content: { cmd: "clear_serial" } }) });
const rstBtn = h("button", { class: "act", text: "Reset to examples", onclick: () => confirm("Reset both sides to the built-in examples?") && wsSend({ method: "custom", content: { cmd: "reset" } }) });
const serialPre = h("pre", { style: "max-height:200px" });
const bdl = h("a", { class: "act", text: "Download backend G-code", href: "#" });
be.extra.append(h("div", { class: "bar" }, sendBtn, clrBtn, rstBtn, bdl),
  h("div", { class: "sim", text: "SIMULATED serial port: nothing is written to hardware. The backend only logs what it would send over /dev/ttyACM0." }), serialPre);

function renderFront() {
  const data = { scripts: model.get("scripts"), active: model.get("active") };
  let info = null;
  if (feBusy) info = { busy: true };
  else if (feG) info = feG.ok ? { ...feG, excerpt: excerptOf(feG.text) } : feG;
  fe.update(data, info);
  if (feG && feG.ok && !feBusy) { dl.href = feBlobUrl; dl.setAttribute("download", feG.name.split("/").pop() + ".gcode"); dl.style.opacity = 1; } else { dl.removeAttribute("href"); dl.style.opacity = .4; }
}
function renderBackend() {
  if (!bv) return;
  const g = bv.gcode;
  be.update(bv.state, g.ok ? g : { ok: false, error: g.error });
  if (beBlobUrl) { bdl.href = beBlobUrl; bdl.setAttribute("download", "backend-" + g.name.split("/").pop() + ".gcode"); bdl.style.opacity = 1; } else { bdl.removeAttribute("href"); bdl.style.opacity = .4; }
  serialPre.textContent = bv.serial.length ? bv.serial.join("\n") : "(serial log empty)";
  serialPre.scrollTop = serialPre.scrollHeight;
}
let traitsHashFE = "";
function renderStatus() {
  traitsHashFE = sha256Hex(enc.encode(JSON.stringify({ scripts: model.get("scripts"), active: model.get("active") }))).slice(0, 12);
  $("#status").replaceChildren(
    h("span", { class: "pill " + (connected ? "ok" : "bad"), text: connected ? "● simulated backend linked (Web Worker)" : "○ backend starting…" }),
    h("span", { class: "pill", text: "rev " + serverRev }),
    h("span", { class: "pill", text: "FE traits " + traitsHashFE }),
    h("span", { class: "pill", text: "BE traits " + (bv ? bv.traitsHash : "–") }),
    h("span", { class: "pill", text: worker ? "FE via Web Worker" : "FE on main thread" }));
}
function renderMatch() {
  renderStatus();
  const el = $("#match"); const parts = [];
  let cls = "wait";
  const inSync = bv && bv.traitsHash === traitsHashFE;
  parts.push(inSync ? "✓ Traits in sync (scripts + active identical, hash " + traitsHashFE + ")" : "… traits differ (hash FE " + traitsHashFE + " vs BE " + (bv ? bv.traitsHash : "–") + ") – syncing or backend busy");
  if (inSync && feG && !feBusy && bv.gcode.scriptId === feG.scriptId) {
    if (!feG.ok && !bv.gcode.ok) { cls = feG.error === bv.gcode.error ? "ok" : "bad"; parts.push((cls === "ok" ? "✓ both sides report the same error: " : "✗ different errors: ") + feG.error); }
    else if (feG.ok && bv.gcode.ok) {
      const same = feG.sha === bv.gcode.sha && feG.count === bv.gcode.count && feG.bytes === bv.gcode.bytes;
      cls = same ? "ok" : "bad";
      parts.push(same ? `✓ G-code MATCH: ${feG.count} strings, ${feG.bytes.toLocaleString()} bytes, sha256 ${feG.sha.slice(0, 16)}…` : `✗ G-code MISMATCH: FE ${feG.count}/${feG.sha.slice(0, 12)} vs BE ${bv.gcode.count}/${bv.gcode.sha.slice(0, 12)}`);
    } else { cls = "bad"; parts.push("✗ one side failed: FE " + (feG.ok ? "ok" : feG.error) + " / BE " + (bv.gcode.ok ? "ok" : bv.gcode.error)); }
  } else parts.push("… G-code comparison pending");
  el.className = cls; el.replaceChildren(...parts.map((p) => h("div", { text: p })));
}
function renderAll() { renderFront(); renderBackend(); renderMatch(); }
$("#clearlog").onclick = () => { logLines.length = 0; $("#msglog").textContent = ""; };
window.__poc = { model, get bv() { return bv; }, get feG() { return feG; } };
renderAll(); runFront(); connect();

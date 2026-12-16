#!/usr/bin/env node
// v104 host test: job sinks "app" and "both" and POST /gcode/exchange on the REAL Moddable HTTP server of the
// Linux host build (same main.js / manifest as the board). The app side is es6/device-client.js (makeDevice +
// runLoopback) with es6/printer-sim.js, as in the browser. "both" streams to printer_sim.mjs over a pty pair.
//   MODDABLE=~/Projects/moddable node host/test-loopback-http.mjs
// Needs: Moddable tools built for Linux, socat, python3. Host XS checksum of the duck job: a3f28c7a.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeDevice, runLoopback } from "../../es6/device-client.js";
import { PrinterSim } from "../../es6/printer-sim.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const M = process.env.MODDABLE;
if (!M) { console.error("set MODDABLE"); process.exit(2); }
const env = { ...process.env, PATH: M + "/build/bin/lin/release:" + process.env.PATH };
const b = spawnSync("mcconfig", ["-i", "-m", "-p", "x-cli-lin", "-t", "build"], { cwd: root, env, encoding: "utf8" });
if (b.status !== 0) { console.error(b.stdout + b.stderr); process.exit(1); }
const T = fs.mkdtempSync(path.join(os.tmpdir(), "v104-"));
fs.mkdirSync(T + "/scripts"); fs.mkdirSync(T + "/fx");
spawnSync("python3", [path.join(here, "job-fixtures.py"), T + "/fx"]);
const PORT = Number(process.env.HTTPPORT || 8099), U = "http://127.0.0.1:" + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = [];
const socat = spawn("socat", ["pty,raw,echo=0,link=" + T + "/esp", "pty,raw,echo=0,link=" + T + "/prn"], { stdio: "ignore" }); kids.push(socat);
await sleep(800);
const simLog = fs.openSync(T + "/sim.log", "w");
kids.push(spawn("node", [path.join(root, "pi/printer_sim.mjs"), "--port", T + "/prn", "--buffer", "4", "--speed", "20000", "--instant-temp", "--idle", "2"], { stdio: ["ignore", simLog, simLog] }));
const devLog = fs.openSync(T + "/dev.log", "w");
kids.push(spawn(M + "/build/bin/lin/instrument/esp32-stream", [], { stdio: ["ignore", devLog, devLog], env: { ...process.env,
  ESP32_STREAM_ssid: "Moddable Guest", ESP32_STREAM_password: "simulated", ESP32_STREAM_httpPort: String(PORT),
  ESP32_STREAM_serialDevice: T + "/esp", ESP32_STREAM_scriptRoot: T + "/scripts/", ESP32_STREAM_jobFresh: "0" } }));
const end = (code) => { for (const k of kids) { try { k.kill(); } catch {} } console.log("logs: " + T); process.exit(code); };
let fail = 0;
const chk = (name, got, want) => { const good = got === want; if (!good) fail = 1; console.log((good ? "ok   " : "FAIL ") + name + (good ? "" : " (got " + JSON.stringify(got) + ", want " + JSON.stringify(want) + ")")); };
const device = makeDevice({ fetch, base: U, timeoutMs: 30000 });
for (let i = 0; i < 60; i++) { try { await device.status(); break; } catch { await sleep(500); } }
const DUCK_FNV = "a3f28c7a", LINES = 35075, BYTES = 1132413;
const job = JSON.parse(fs.readFileSync(T + "/fx/job-lib.json", "utf8"));
try {
  chk("PUT duck.js", (await device.save("duck", fs.readFileSync(T + "/fx/duck.js", "utf8"))).name, "duck");
  const g = await fetch(U + "/gcode/exchange");
  chk("GET /gcode/exchange -> 405", g.status, 405);
  const idle = await device.exchange({});
  chk("exchange with no stream: idle, done, no lines", idle.state + "/" + idle.done + "/" + idle.lines.length, "idle/true/0");
  const pre = await fetch(U + "/gcode/exchange", { method: "OPTIONS", headers: { Origin: "http://localhost:8000", "Access-Control-Request-Method": "POST" } });
  chk("OPTIONS /gcode/exchange from localhost -> 204", pre.status, 204);

  // 1. loopback: the board streams into the app's PrinterSim
  const r1 = await device.job({ ...job, sink: "app" });
  chk("POST /job sink app -> started", r1.started && r1.started.ok && r1.started.sink, "app");
  const st0 = await device.status();
  chk("/status sink app, inflight 32", st0.sink + "/" + st0.inflight, "app/32");
  const sim = new PrinterSim({ bufferSize: 16, instantTemp: true });
  let maxOut = 0;
  const t0 = Date.now();
  const lb = runLoopback({ device, sim, sink: "app", speed: () => 0, intervalMs: 5, onState: (s, r) => { maxOut = Math.max(maxOut, r.stats.inflight); } });
  const info = await lb.done;
  const s1 = await device.status(), ss = sim.getState();
  chk("loopback done", !!info.done + "/" + s1.state, "true/done");
  chk("board: lines / bytes / fnv", s1.lines + "/" + s1.bytes + "/" + s1.fnv, LINES + "/" + BYTES + "/" + DUCK_FNV);
  chk("app PrinterSim: lines / bytes / fnv", ss.linesReceived + "/" + ss.bytes + "/" + ss.fnv1a32, LINES + "/" + BYTES + "/" + DUCK_FNV);
  chk("acks = lines, none missing", s1.acks + "/" + s1.missingAcks, LINES + "/0");
  chk("inflight window never above 32", maxOut <= 32 && maxOut > 0, true);
  console.log("     loopback: " + info.rounds + " exchanges, " + ((Date.now() - t0) / 1000).toFixed(1) + " s, " + Math.round(LINES / ((Date.now() - t0) / 1000)) + " lines/s, max inflight " + maxOut);
  const sim1 = fs.readFileSync(T + "/sim.log", "utf8");
  chk("printer_sim.mjs on UART2 got nothing", /lines=[1-9]/.test(sim1), false);

  // 2. mirror: UART2 (printer_sim.mjs) owns the acks, the app's 3D twin gets a copy
  const r2 = await device.job({ ...job, sink: "both" });
  chk("POST /job sink both -> started", r2.started && r2.started.ok && r2.started.sink, "both");
  const mir = new PrinterSim({ bufferSize: 16, instantTemp: true, rxLimit: 1e6 });
  const lb2 = runLoopback({ device, sim: mir, sink: "both", speed: () => 0, intervalMs: 20, maxLines: 64 });
  const info2 = await lb2.done;
  const s2 = await device.status();
  chk("mirror: UART2 stream done, fnv", s2.state + "/" + s2.lines + "/" + s2.fnv, "done/" + LINES + "/" + DUCK_FNV);
  const dropped = info2.last.dropped || 0, got = mir.getState().linesReceived;
  chk("mirror: received + dropped = all lines", got + dropped, LINES);
  if (!dropped) chk("mirror: no drops, app fnv", mir.getState().fnv1a32, DUCK_FNV);
  console.log("     mirror: " + got + " lines in the app, dropped " + dropped + ", " + info2.rounds + " exchanges, UART2 " + (s2.elapsedMs / 1000).toFixed(1) + " s");
  let sim2 = "";
  for (let i = 0; i < 40 && !sim2.includes("DONE"); i++) { await sleep(250); sim2 = fs.readFileSync(T + "/sim.log", "utf8"); }
  chk("printer_sim.mjs on UART2 saw the mirror job's checksum", sim2.includes("fnv1a32=" + DUCK_FNV), true);

  // 3. GET /run ... &sink=app (saved script) answers with sink app
  fs.writeFileSync(T + "/fx/job.js", job.script);
  await device.save("duckjob", job.script);
  const r3 = await (await fetch(U + "/run?name=duckjob&sink=app")).json();
  chk("GET /run?...&sink=app -> started sink app", r3.started && r3.started.sink, "app");
  const sim3 = new PrinterSim({ instantTemp: true });
  const info3 = await runLoopback({ device, sim: sim3, sink: "app", speed: () => 0, intervalMs: 5 }).done;
  chk("/run loopback fnv", info3.done + "/" + sim3.getState().fnv1a32, "true/" + DUCK_FNV);
} catch (e) {
  console.log("FAIL " + (e && e.stack || e)); fail = 1;
}
console.log(fail ? "FAILED" : "all loopback HTTP checks passed");
end(fail);

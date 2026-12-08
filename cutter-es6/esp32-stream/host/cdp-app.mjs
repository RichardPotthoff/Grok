// v93 browser test driver for host/test-app-browser.sh (Chrome DevTools protocol over Node's WebSocket; Node >= 22).
//   node host/cdp-app.mjs <debugPort> <url> same|cross   (env FX = {"job": <job script>}, ADDR = board address for "cross")
// minimal CDP driver: node cdp.mjs <debugPort> <url> <scenario>
const [port, url, scenario] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tabs = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" })).json();
const ws = new WebSocket(tabs.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const events = [];
let promptText = "";
ws.addEventListener("message", (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  else if (d.method) {
    events.push(d);
    if (d.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true, promptText });
    if (d.method === "Runtime.consoleAPICalled") console.log("  console:", d.params.args.map((a) => a.value ?? a.description).join(" "));
    if (d.method === "Runtime.exceptionThrown") console.log("  EXCEPTION:", JSON.stringify(d.params.exceptionDetails).slice(0, 400));
  }
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result.result.value; };
await send("Page.enable"); await send("Runtime.enable");
await send("Page.navigate", { url });
await sleep(3000);
const click = (label) => ev(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);
const clickRow = (label) => ev(`(() => { const b = [...document.querySelectorAll('button.anyui-tree-row')].find(b => b.querySelector('.anyui-tree-label').textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);
const txt = () => ev("document.body.innerText");
const logText = () => ev("window.drawingRepl.repl.log.join('\\n')");
let fail = 0;
const ok = (name, cond, extra = "") => { console.log((cond ? "ok   " : "FAIL ") + name + (cond ? "" : " " + extra)); if (!cond) fail = 1; };
const S = JSON.parse(process.env.FX || "{}");

if (scenario === "cross") {
  promptText = process.env.ADDR;
  ok("Printer rail button", await click("Printer"));
  await sleep(500);
  ok("no address hint", /No address set/.test(await txt()));
  ok("Address button", await click("Address"));
  await sleep(2500);
}
ok("Printer panel open", scenario === "cross" ? true : await click("Printer"));
await sleep(2500);
let t = await txt();
ok("panel shows the state", /state\s+(idle|done)/.test(t), t.slice(0, 600));
ok("panel shows wifi up", /wifi\s+up/.test(t));
ok("Done (files view)", await click("Done"));
await sleep(500);
t = await txt();
ok("Device folder listed", /Device/.test(t));
ok("open Device folder", await clickRow("Device"));
await sleep(400);
t = await txt();
ok("device script duck listed", /\bduck\b/.test(t), t.slice(0, 800));
ok("open duck", await clickRow("duck"));
await sleep(1200);
t = await txt();
ok("duck opened read-only from device", /Device\/duck \(on the device\)/.test(t), t.slice(0, 500));
ok("Delete button offered for a device script", /Delete/.test(t));
ok("editor shows the library text", (await ev("document.body.innerText.includes('store(\"outline\", duck)') || [...document.querySelectorAll('textarea')].some(x => x.value.includes('store(\"outline\"'))")));
// a new local script with the job text, then Send job
await ev(`(async () => { const d = window.drawingRepl; })()`);
ok("Done", await click("Done"));
await sleep(300);
ok("+ Script refused inside Device/", (await click("+ Script")) && (await sleep(300), /Device are read-only/.test(await logText())));
ok("up to the root", await clickRow(".."));
await sleep(300);
ok("+ Script", await click("+ Script"));
await sleep(600);
await ev(`(() => { const eds = window.drawingRepl.editors; const ed = eds[eds.length - 1]; ed.set("value", ${JSON.stringify(S.job)}); ed.save_changes(); return true; })()`);
// syntax pre-check
await ev(`(() => { const eds = window.drawingRepl.editors; const ed = eds[eds.length - 1]; ed.set("value", "const b = ;"); ed.save_changes(); return true; })()`);
ok("Send job (syntax error)", await click("Send job"));
await sleep(500);
ok("syntax error caught in the browser, not sent", /err syntax.*not sent/.test(await logText()), (await logText()).slice(-300));
await ev(`(() => { const eds = window.drawingRepl.editors; const ed = eds[eds.length - 1]; ed.set("value", ${JSON.stringify(S.job)}); ed.save_changes(); return true; })()`);
// Run locally: load("duck/outline") falls back to the device copy
ok("Run (local, uses the device's duck.js)", await click("Run"));
await sleep(4000);
let L = await logText();
await ev(`(() => { const f = [...document.querySelectorAll('form')].find(f => f.textContent.includes('Save G-code?')); if (f) [...f.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click(); return !!f; })()`);
await sleep(500);
L = await logText();
ok("local run imported the device script", /ran device script duck for duck\/outline/.test(L), L.slice(-600));
ok("Send job", await click("Send job"));
await sleep(500);
ok("job form shown", /Nozzle °C/.test(await txt()));
await ev(`(() => { const f = [...document.querySelectorAll('form')].pop(); const i = [...f.querySelectorAll('input')]; i[4].value = 'paced'; f.querySelector('button[type=submit]').click(); return true; })()`);
await sleep(4000);
L = await logText();
ok("job compiled on the device and printing", /device: job \d+ compiled in \d+ ms \(cutter-cb\), printing paced/.test(L), L.slice(-600));
ok("device log relayed", /device: duck library: area 2000/.test(L));
t = await txt();
ok("panel: printing / running / progress", /state\s+(running|done)/.test(t) && /progress/.test(t), t.slice(0, 900));
for (let i = 0; i < 60 && !/state\s+done/.test(t); i++) { await sleep(1000); t = await txt(); }
ok("panel: done with checksum 9bf68209", /state\s+done/.test(t) && /checksum\s+9bf68209/.test(t), t.slice(0, 900));
// v94 Send G-code: the app runs the script, makes the G-code and uploads it into the board's flash; it streams from there
ok("Send G-code", await click("Send G-code"));
await sleep(500);
ok("G-code form shown", /Nozzle °C/.test(await txt()));
await ev(`(() => { const f = [...document.querySelectorAll('form')].pop(); const i = [...f.querySelectorAll('input')]; i[4].value = 'paced'; f.querySelector('button[type=submit]').click(); return true; })()`);
for (let i = 0; i < 60 && !/\.gcode in flash|err device G-code|err G-code/.test(L = await logText()); i++) await sleep(1000);
ok("G-code uploaded to flash and printing", /device: .+\.gcode in flash \(\d+ lines, \d+ KB in [\d.]+ s(; flash \d+ of \d+ KB used)?\), printing paced/.test(L), L.slice(-600));
t = await txt();
for (let i = 0; i < 90 && !/state\s+done/.test(t); i++) { await sleep(1000); t = await txt(); }
const ck = (t.match(/checksum\s+([0-9a-f]{8})/) || [])[1];
console.log("  G-code from the app (V8) streamed from flash: checksum " + ck);
const sent = (L.match(/\.gcode in flash \((\d+) lines/) || [])[1];
ok("panel: G-code stream done, all " + sent + " lines", /state\s+done/.test(t) && !!ck && new RegExp("progress\\s+" + Number(sent).toLocaleString("en-US") + " lines").test(t), t.slice(0, 900));
// To device: save the current script as lib2
promptText = "lib2";
ok("To device", await click("To device"));
await sleep(1500);
L = await logText();
ok("saved to device", /device: saved lib2\.js/.test(L), L.slice(-300));
console.log(fail ? "browser: FAILED" : "browser: all checks passed");
ws.close();
process.exit(fail);

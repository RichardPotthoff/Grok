#!/usr/bin/env node
// v93 unit tests (Node; no browser): ../es6/device-client.js — addresses, requests and errors with a fake fetch,
// the browser-side syntax check, device names, the Printer panel rows and the Device folder nodes.
//   node host/test-device-client.js
import assert from "node:assert/strict";
import {
  defaultBase, normBase, makeDevice, checkSyntax, deviceName, formatJobError, statusView, treeNodes, isDevicePath,
  restartDone, makeBoardLink,
} from "../../es6/device-client.js";
import { TRAITS, encode, decode } from "../../es6/sync-schema.js";   // v107g

let n = 0;
const t = async (name, f) => { await f(); n++; console.log("ok  ", name); };
const json = (status, body) => ({ ok: status < 300, status, headers: new Map([["content-type", "application/json"]]), json: async () => body, text: async () => JSON.stringify(body) });
const text = (status, body) => ({ ok: status < 300, status, headers: new Map([["content-type", "text/javascript"]]), json: async () => JSON.parse(body), text: async () => body });

await t("addresses", () => {
  assert.equal(defaultBase({ protocol: "http:", pathname: "/app/", origin: "http://10.0.0.39" }), "http://10.0.0.39");
  assert.equal(defaultBase({ protocol: "http:", pathname: "/app", origin: "http://10.0.0.39" }), "http://10.0.0.39");
  assert.equal(defaultBase({ protocol: "http:", pathname: "/cutter-drawing.html", origin: "http://localhost:8000" }), "");
  assert.equal(defaultBase({ protocol: "file:", pathname: "/app/" }), "");
  assert.equal(normBase(" 10.0.0.39/ "), "http://10.0.0.39");
  assert.equal(normBase("http://10.0.0.39:8080"), "http://10.0.0.39:8080");
  assert.equal(normBase(""), "");
  assert.ok(isDevicePath("Device/x") && isDevicePath("Device") && !isDevicePath("Devices/x"));
});
await t("requests: methods, URLs, headers, bodies", async () => {
  const calls = [];
  const fetch = async (url, o) => {
    calls.push([o.method, url, o.headers && o.headers["content-type"], o.body]);
    if (url.endsWith("/scripts")) return json(200, { ok: true, scripts: [{ name: "lib/duck", size: 3 }] });
    if (o.method === "GET" && url.includes("/scripts/")) return text(200, "abc");
    return json(200, { ok: true, name: "lib/duck", size: 3 });
  };
  const d = makeDevice({ fetch, base: "10.0.0.39" });
  assert.deepEqual((await d.list()).scripts, [{ name: "lib/duck", size: 3 }]);
  assert.equal(await d.read("lib/duck"), "abc");
  await d.save("lib/duck", "abc");
  await d.remove("lib/duck");
  await d.job({ script: "x" });
  assert.deepEqual(calls, [
    ["GET", "http://10.0.0.39/scripts", undefined, undefined],
    ["GET", "http://10.0.0.39/scripts/lib%2Fduck.js", undefined, undefined],
    ["PUT", "http://10.0.0.39/scripts/lib%2Fduck.js", "text/javascript", "abc"],
    ["DELETE", "http://10.0.0.39/scripts/lib%2Fduck.js", undefined, undefined],
    ["POST", "http://10.0.0.39/job", "application/json", '{"script":"x"}'],
  ]);
});
await t("errors: unreachable, timeout, HTTP, job error body, mixed content, no address", async () => {
  await assert.rejects(makeDevice({ fetch: async () => { throw new TypeError("Load failed"); }, base: "10.0.0.39" }).status(), (e) => e.unreachable && /unreachable/.test(e.message));
  const slow = (url, o) => new Promise((_, rej) => o.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; rej(e); }));
  await assert.rejects(makeDevice({ fetch: slow, base: "x", timeoutMs: 20 }).list(), (e) => e.unreachable && /timeout/.test(e.message));
  await assert.rejects(makeDevice({ fetch: async () => json(409, { ok: false, error: "a stream is running; GET /stop first" }), base: "x" }).save("a", "b"),
    (e) => e.status === 409 && /stream is running/.test(e.message));
  const err = { phase: "runtime", name: "TypeError", message: "boom", line: 4 };
  await assert.rejects(makeDevice({ fetch: async () => json(400, { ok: false, error: err, log: ["1"] }), base: "x" }).job({}),
    (e) => e.status === 400 && e.body.log[0] === "1" && e.message === "runtime error line 4: boom");
  await assert.rejects(makeDevice({ fetch: async () => json(200, {}), base: "10.0.0.39", pageProtocol: "https:" }).status(), /mixed content/);
  await assert.rejects(makeDevice({ fetch: async () => json(200, {}), base: "" }).status(), /no printer address/);
});
await t("checkSyntax", () => {
  assert.equal(checkSyntax("const a = await load('x');\nstream(a, printer());"), null);
  const e = checkSyntax("const a = 1;\nconst b = ;\n");
  assert.ok(e && e.message);
  assert.equal(checkSyntax("null.x"), null);  // runtime, not syntax
});
await t("deviceName / formatJobError", () => {
  assert.equal(deviceName("my parts/duck v2"), "my parts/duck v2");
  assert.equal(deviceName("Device/lib/duck.js"), "lib/duck");
  assert.equal(deviceName("a:b/../c"), "a_b/_/c");
  assert.equal(formatJobError({ phase: "library", script: "duck", message: "x" }), "library error in device script duck: x");
  assert.equal(formatJobError({ phase: "syntax", message: "missing expression" }), "syntax error: missing expression");
});
await t("statusView rows", () => {
  const rows = statusView({
    state: "running", mode: "paced", inflight: 4, lines: 1200, bytes: 40960, z: 0.6, acks: 1196, elapsedMs: 12000, linesPerSec: 100, fnv: "abcd0123",
    job: { loaded: { name: "duck", expect: { lines: 2400 } }, streaming: { name: "duck" }, last: { ok: true, name: "duck", ms: 812, cursor: "cutter-cb", mem: { peakExtra: 40960 } } },
    wifi: { state: "up", ssid: "net", ip: "10.0.0.39" }, memdiag: { free: 70000, largest: 50000, minFree: 60000 },
  });
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  assert.equal(m.state, "running (paced, 4 in flight)");
  assert.equal(m.printing, "duck");
  assert.equal(m.progress, "1,200 lines · 40.0 KB · z 0.6 mm · 50.0%");
  assert.equal(m.checksum, "abcd0123");
  assert.equal(m.wifi, "up net 10.0.0.39");
  assert.match(m.heap, /^68\.4 KB free/);
  assert.equal(m["last job"], "duck ✓ 812 ms · cutter-cb · compile +40.0 KB");
  const bad = statusView({ state: "idle", job: { last: { ok: false, name: "x", error: { phase: "syntax", message: "m" } } }, wifi: { state: "up" }, memdiag: { free: 20000 } });
  assert.ok(bad.find((r) => r.key === "last job").warn);
  assert.ok(bad.find((r) => r.key === "heap").warn);
  assert.deepEqual(statusView(null), []);
});
await t("treeNodes", () => {
  assert.deepEqual(treeNodes(null, "unreachable"), [
    { id: "Device", parent: "", label: "Device", kind: "branch" },
    { id: "dev:!", parent: "Device", label: "unreachable", kind: "leaf" },
  ]);
  const nodes = treeNodes([{ name: "lib/duck" }, { name: "lib/star" }, { name: "top" }]);
  assert.deepEqual(nodes.map((x) => x.id), ["Device", "Device/lib", "dev:lib/duck", "dev:lib/star", "dev:top"]);
  assert.equal(nodes[2].parent, "Device/lib");
  assert.equal(treeNodes([]).at(-1).id, "dev:!");
});
await t("v94 restart result, panel rows", async () => {
  const err = { phase: "memory", name: "RangeError", message: "out of memory: compile needs ~66 KB" };
  assert.equal(formatJobError(err).includes("out of memory"), true);
  assert.equal(restartDone(null, "a"), null);
  assert.equal(restartDone({ bootId: "a", job: { last: { ok: true } } }, "a"), null);         // not restarted yet
  assert.equal(restartDone({ bootId: "b", job: { compiling: true, last: null } }, "a"), null); // compiling
  assert.equal(restartDone({ bootId: "b", job: { last: null } }, "a"), null);
  const ok = restartDone({ bootId: "b", state: "running", job: { last: { ok: true, id: 1, ms: 900, cursor: "cutter-cb" } } }, "a");
  assert.deepEqual(ok, { ok: true, text: "after the restart: job 1 compiled in 900 ms (cutter-cb), printing" });
  const no = restartDone({ bootId: "b", job: { last: { ok: false, error: err } } }, "a");
  assert.equal(no.ok, false);
  assert.match(no.text, /out of memory/);
  const rows = statusView({ state: "idle", job: { last: { name: "spine", pending: true, ok: false } }, memdiag: { free: 90000, largest: 80000, minFree: 85000, xs: { slotHeld: 65536, chunkHeld: 40960 }, stackFree: 3000 } });
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  assert.match(m["last job"], /restarting to compile on a fresh heap/);
  assert.match(m.heap, /xs 104\.0 KB · stack 2\.9 KB spare/);
});
await t("v107g sync schema + board link (poll, lean, ws-json, ws-bin)", async () => {
  const all = { hash: "9ffd8d05", state: "running", mode: "free", lines: 38913, acks: 38909, bytes: 1234567, z: 12.4, free: 61234 };
  const view = new DataView(new ArrayBuffer(64));
  const nb = encode(view, all, TRAITS.map((x) => x[1]));
  assert.equal(nb, 8 + 2 * 1 + 5 * 4 + 4);   // 8 ids; state, mode u8; hash, lines, acks, bytes, free u32; z f32
  assert.deepEqual(decode(new DataView(view.buffer, 0, nb)), all);
  const frame = view.buffer.slice(0, nb);
  assert.deepEqual(decode(new DataView(view.buffer, 0, encode(view, { hash: "", state: "idle" }, ["hash", "state"]))), { hash: "", state: "idle" });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let k = 0;
  const device = { progress: async () => ({ ...all, lines: 100 + (k++ > 0 ? 1 : 0) }) };
  const seen = [];
  const doc = { hidden: false, fns: [], addEventListener(e, f) { this.fns.push(f); }, removeEventListener() {} };
  const l = makeBoardLink({ device, base: "10.0.0.39", mode: "poll", doc });   // poll: GET /progress, changed names only
  l.on("change", (names) => seen.push(names));
  l.setActive(true);
  await sleep(10);
  assert.equal(l.get("lines"), 100);
  assert.equal(seen[0].length, 8);
  l.close();
  k = 0;
  doc.hidden = true; doc.fns = [];
  const lean = makeBoardLink({ device, base: "10.0.0.39", mode: "lean", doc });   // lean: nothing while hidden, one poll when visible
  lean.setActive(true);
  await sleep(10);
  assert.equal(lean.get("lines"), undefined);
  doc.hidden = false; doc.fns.forEach((f) => f());
  await sleep(10);
  assert.equal(lean.get("lines"), 100);
  lean.close();
  const socks = [];
  class FakeWS { constructor(url) { this.url = url; socks.push(this); } close() { this.closed = true; } }
  for (const mode of ["ws-json", "ws-bin"]) {   // ws: URL, JSON text and binary frames into the same traits
    const w = makeBoardLink({ device, base: "10.0.0.39", mode, WebSocket: FakeWS, doc });
    w.setActive(true);
    const s = socks.at(-1);
    assert.equal(s.url, "ws:" + "\x2f\x2f10.0.0.39/sync" + (mode === "ws-bin" ? "?bin=1" : ""));
    if (mode === "ws-json") s.onmessage({ data: JSON.stringify({ ...all, name: "duck" }) });
    else { s.onmessage({ data: frame }); s.onmessage({ data: JSON.stringify({ name: "duck" }) }); }
    assert.deepEqual(w.traits(), { ...all, name: "duck" });
    w.close();
    assert.ok(s.closed);
  }
});
console.log(`device-client: all ${n} tests passed`);

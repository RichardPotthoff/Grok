#!/usr/bin/env node
// Unit tests for wifi-session.js and gc-delta.js (Node; no Moddable).
//   node host/test-wifi-session.js
import assert from "node:assert/strict";
import { startWiFi, nextBackoff, wifiReasonName, BACKOFF0, BACKOFF_CAP, READY_MS, EVT_ASSOCIATED, EVT_DISCONNECT, EVT_GOTIP } from "../wifi-session.js";
import { newGcState, accumulateGc } from "../gc-delta.js";

function testGcDelta() {
  const s = newGcState();
  assert.equal(accumulateGc(s, 0), 0);
  assert.equal(accumulateGc(s, 2), 2);
  assert.equal(accumulateGc(s, 5), 5);
  assert.equal(accumulateGc(s, 0), 5);   // instruments reset
  assert.equal(accumulateGc(s, 1), 6);
  assert.equal(accumulateGc(s, 1), 6);
  assert.equal(accumulateGc(s, 0), 6);
  // the v75 bug: start=5, end=0 after a reset would have been -5
  const t = newGcState();
  accumulateGc(t, 5);
  const start = t.total;            // 0; the 5 were before the test
  accumulateGc(t, 0);
  accumulateGc(t, 1);
  assert.equal(t.total - start, 1);
  accumulateGc(t, -1);              // no instrumentation
  assert.equal(t.total, 1);
  assert.equal(nextBackoff(1000), 2000);
  assert.equal(nextBackoff(8000), 10000);
  assert.equal(nextBackoff(10000), 10000);
  assert.equal(BACKOFF0, 1000);
  assert.equal(BACKOFF_CAP, 10000);
  assert.equal(READY_MS, 20000);
  console.log("ok gc-delta and backoff");
}

class MockTimer {
  constructor(clock) {
    this.clock = clock;
    this.nextId = 1;
    this.items = [];
  }
  set(fn, ms) {
    const id = { id: this.nextId++, fn, at: this.clock.now + ms };
    this.items.push(id);
    return id;
  }
  clear(id) {
    this.items = this.items.filter((x) => x !== id);
  }
  runDue() {
    // fire every timer that is due, including ones scheduled by earlier callbacks
    for (;;) {
      const due = this.items.filter((x) => x.at <= this.clock.now).sort((a, b) => a.at - b.at);
      if (!due.length) return;
      for (const t of due) this.clear(t);
      for (const t of due) t.fn();
    }
  }
}

class MockWiFi {
  constructor(opts) {
    this._onChanged = opts.onChanged;
    this.connection = 200;
    this.address = undefined;
    this.SSID = undefined;
    this._connecting = false;
    this.connectCalls = [];
    this.scanCalls = 0;
    this._scan = null;
    MockWiFi.instances.push(this);
  }
  connect(opts) {
    if (this._connecting || this.connection === 300) throw new Error("already connecting");
    if (opts.secure) throw new Error("secure must not be passed");
    if (!opts.SSID) throw new Error("SSID required");
    this.connectCalls.push({ ...opts });
    this._connecting = true;
    this.connection = 300;
    this._opts = opts;
  }
  succeed(ip = "192.168.1.10") {
    this._connecting = false;
    this.connection = 500;
    this.address = ip;
    this.SSID = this._opts.SSID;
    this._onChanged.call(this, "connection");
    this._onChanged.call(this, "address");
  }
  fail() {
    this._connecting = false;
    this.connection = 200;
    this.address = undefined;
    this.SSID = undefined;
    this._onChanged.call(this, "connection");
  }
  drop() {
    this._connecting = false;
    this.connection = 200;
    this.address = undefined;
    this.SSID = undefined;
    this._onChanged.call(this, "connection");
  }
  scan(opts) {
    if (!opts || typeof opts.onFound !== "function") throw new Error("onFound required");
    this.scanCalls++;
    this._scan = opts;
  }
  deliverScan(records) {
    const s = this._scan;
    this._scan = null;
    for (const r of records) s.onFound(r);
    s.onComplete();
  }
  associate() {
    this._connecting = false;
    this.connection = 400;
    this._onChanged.call(this, "connection");
  }
  disconnect() {
    this.disconnectCalls = (this.disconnectCalls || 0) + 1;
    if (this.connection === 200 && !this._connecting) return;
    this._connecting = false;
    this.connection = 200;
    this.address = undefined;
    this.SSID = undefined;
    this._onChanged.call(this, "connection");
  }
  close() { this.closed = true; }
}
MockWiFi.instances = [];

class MockWifiDiag {
  constructor() { this.pending = []; this.installed = 0; this.logLevel = 0; this.native = true; }
  install() { this.installed++; }
  setLog(level) { this.logLevel = level; }
  push(kind, reason, tMs) { this.pending.push({ kind, reason, tMs: tMs || 0 }); }
  take(out) {
    const n = Math.min(this.pending.length, 16);
    const w = new Uint32Array(out.buffer, out.byteOffset, 1 + 16 * 3);
    w[0] = n;
    for (let i = 0; i < n; i++) {
      w[1 + i * 3] = this.pending[i].kind;
      w[2 + i * 3] = this.pending[i].reason;
      w[3 + i * 3] = this.pending[i].tMs;
    }
    this.pending = [];
  }
}

function setup(extra = {}) {
  MockWiFi.instances = [];
  const clock = { now: 0 };
  const timer = new MockTimer(clock);
  const logs = [];
  const ev = { up: 0, reup: 0, down: 0, timeout: 0 };
  const info = { state: "off" };
  const session = startWiFi({
    WiFi: MockWiFi, Timer: timer, now: () => clock.now, log: (s) => logs.push(s),
    ssid: "xfinity-475D", password: "secret-password",
    info, readyMs: 20000,
    onUp: () => ev.up++,
    onReup: () => ev.reup++,
    onDown: () => ev.down++,
    onTimeout: () => ev.timeout++,
    ...extra,
  });
  const wifi = MockWiFi.instances[0];
  function advance(ms) {
    clock.now += ms;
    timer.runDue();
  }
  return { clock, timer, logs, ev, info, session, wifi, advance };
}


function testRetryBackoffAndScan() {
  const { wifi, ev, logs, info, advance } = setup();
  assert.equal(wifi.connectCalls.length, 1);
  assert.deepEqual(wifi.connectCalls[0], { SSID: "xfinity-475D", password: "secret-password" });
  assert.ok(!("secure" in wifi.connectCalls[0]));
  wifi.fail();
  // first failure: no scan, no hint, retry immediately (wifiRetryMs default 0)
  assert.equal(wifi.scanCalls, 0, "first fail must not scan");
  assert.ok(!logs.some((s) => s.includes("hint:")), "first fail must not print the hint");
  assert.ok(logs.some((s) => s.includes("retry in 0 ms")), logs.join("\n"));
  assert.equal(wifi.connectCalls.length, 2);
  assert.equal(ev.timeout, 0);
  assert.equal(ev.up, 0);
  assert.ok(!logs.join("\n").includes("secret-password"), "password must not appear in the log");
  // second failure: scan + reworded hint, then existing backoff (1 s)
  wifi.fail();
  assert.equal(wifi.scanCalls, 1);
  assert.equal(wifi.connectCalls.length, 2);
  wifi.deliverScan([
    { SSID: "other", channel: 1, RSSI: -80, security: "wpa2_psk" },
    { SSID: "xfinity-475D", channel: 6, RSSI: -62, security: "wpa2_psk" },
    { SSID: "guest", channel: 11, RSSI: -90, security: "none" },
  ]);
  const scanLog = logs.find((s) => s.startsWith("wifi: scan found"));
  assert.ok(scanLog, logs.join("\n"));
  assert.ok(scanLog.includes("ch=6") && scanLog.includes("rssi=-62") && scanLog.includes("security=wpa2_psk"));
  assert.ok(scanLog.includes("2 other network(s)"));
  const hint = logs.find((s) => s.includes("hint:"));
  assert.ok(hint, logs.join("\n"));
  assert.ok(hint.includes("normal") && hint.includes("reset") && hint.includes("password is fine"), hint);
  assert.ok(hint.includes("later attempt also failed"));
  assert.ok(hint.includes("5 GHz") && hint.includes("WPA3") && hint.includes("mcconfig"));
  assert.ok(!logs.join("\n").includes("secret-password"));
  assert.equal(info.scan.found, true);
  assert.equal(wifi.connectCalls.length, 2);
  advance(999);
  assert.equal(wifi.connectCalls.length, 2);
  advance(1);
  assert.equal(wifi.connectCalls.length, 3);
  wifi.fail();
  assert.equal(wifi.scanCalls, 1); // only once
  advance(2000);
  assert.equal(wifi.connectCalls.length, 4);
  wifi.fail();
  advance(4000);
  assert.equal(wifi.connectCalls.length, 5);
  wifi.fail();
  advance(8000);
  assert.equal(wifi.connectCalls.length, 6);
  wifi.fail();
  advance(10000);
  assert.equal(wifi.connectCalls.length, 7);
  wifi.fail();
  advance(10000);
  assert.equal(wifi.connectCalls.length, 8);
  console.log("ok first-fail fast retry, scan on second fail, backoff, no password in logs");
}


function testTimeoutThenLateIp() {
  const { wifi, ev, info, logs, advance } = setup();
  wifi.fail();
  assert.equal(wifi.connectCalls.length, 2, "first fail retries immediately");
  assert.equal(wifi.scanCalls, 0);
  wifi.fail();
  assert.equal(wifi.scanCalls, 1, "second fail starts the scan");
  wifi.deliverScan([]);
  const miss = logs.find((s) => s.startsWith("wifi: scan did not find"));
  assert.ok(miss && miss.includes("0 other network(s)"));
  advance(1000); // retry 3 (first backoff)
  wifi.fail();
  advance(2000);
  wifi.fail();
  advance(4000);
  wifi.fail();
  // after scan: 1+2+4 = 7 s of backoffs; plus 13 s = 20 s from t0 (fails and scan are immediate)
  advance(13000);
  assert.equal(ev.timeout, 1);
  assert.equal(ev.up, 0);
  const n = wifi.connectCalls.length;
  assert.ok(n >= 5);
  if (wifi.connection !== 300) advance(10000);
  assert.equal(wifi.connection, 300);
  wifi.succeed("10.0.0.5");
  assert.equal(ev.up, 1);
  assert.equal(ev.timeout, 1);
  assert.equal(ev.reup, 0);
  assert.equal(info.state, "up");
  assert.equal(info.ip, "10.0.0.5");
  assert.ok(logs.some((s) => s.includes("IP address 10.0.0.5")));
  assert.ok(!logs.join("\n").includes("secret-password"));
  console.log("ok 20 s timeout then late IP starts the server once");
}


function testDropAndReconnect() {
  const { wifi, ev } = setup();
  wifi.succeed();
  assert.equal(ev.up, 1);
  const n = wifi.connectCalls.length;
  wifi.drop();
  assert.equal(ev.down, 1);
  assert.equal(wifi.scanCalls, 0, "first drop after up retries immediately, no scan");
  assert.equal(wifi.connectCalls.length, n + 1);
  wifi.succeed("192.168.1.11");
  assert.equal(ev.up, 1);
  assert.equal(ev.reup, 1);
  assert.equal(ev.timeout, 0);
  console.log("ok drop and reconnect calls onReup, not onUp again");
}

function testIgnoreAlreadyConnectingAndPropertyFilter() {
  const { wifi, ev, logs } = setup();
  // second connect while connecting must be skipped by us; also the mock throws
  const before = wifi.connectCalls.length;
  // fire a bogus property
  wifi._onChanged.call(wifi, "rssi");
  wifi._onChanged.call(wifi, "connection"); // still 300: not <=200, not >=500
  assert.equal(ev.up, 0);
  assert.equal(wifi.connectCalls.length, before);
  // already-connecting: call tryConnect path by a stray? we don't. Direct connect throws:
  assert.throws(() => wifi.connect({ SSID: "x" }), /already connecting/);
  console.log("ok property filter and already connecting");
}

function testNoSsid() {
  MockWiFi.instances = [];
  const logs = [];
  let timeout = 0;
  startWiFi({
    WiFi: MockWiFi, Timer: { set() { return 1; }, clear() {} }, now: () => 0, log: (s) => logs.push(s),
    ssid: "", password: "",
    onTimeout: () => timeout++,
  });
  assert.equal(timeout, 1);
  assert.ok(logs.some((s) => s.includes("no ssid")));
  assert.equal(MockWiFi.instances.length, 0);
  console.log("ok no ssid");
}

function testReasonNames() {
  assert.equal(wifiReasonName(2), "AUTH_EXPIRE");
  assert.equal(wifiReasonName(4), "ASSOC_EXPIRE");
  assert.equal(wifiReasonName(15), "4WAY_HANDSHAKE_TIMEOUT");
  assert.equal(wifiReasonName(200), "BEACON_TIMEOUT");
  assert.equal(wifiReasonName(201), "NO_AP_FOUND");
  assert.equal(wifiReasonName(202), "AUTH_FAIL");
  assert.equal(wifiReasonName(203), "ASSOC_FAIL");
  assert.equal(wifiReasonName(204), "HANDSHAKE_TIMEOUT");
  assert.equal(wifiReasonName(undefined), "unknown");
  assert.equal(wifiReasonName(99), "REASON_99");
  console.log("ok reason names");
}


function testAssociateThenAuthFailThenUp() {
  const diag = new MockWifiDiag();
  const { wifi, ev, logs, info } = setup({ WifiDiag: diag });
  assert.equal(diag.installed, 1);
  wifi.associate();
  assert.ok(logs.some((s) => s.includes("associated at") && s.includes("attempt 1")), logs.join("\n"));
  assert.equal(info.attemptsLog[0].associated, true);
  diag.push(EVT_DISCONNECT, 202, 50);
  wifi.fail();
  const d1 = logs.find((s) => s.startsWith("wifi: disconnect"));
  assert.ok(d1 && d1.includes("202 AUTH_FAIL") && d1.includes("associated yes"), logs.join("\n"));
  assert.equal(info.firstAttemptAssociated, true);
  assert.equal(info.attemptsLog[0].fail.reason, 202);
  assert.equal(info.attemptsLog[0].fail.name, "AUTH_FAIL");
  assert.equal(wifi.scanCalls, 0, "AUTH_FAIL on attempt 1 must not scan");
  assert.ok(!logs.some((s) => s.includes("hint:")));
  assert.equal(wifi.connectCalls.length, 2);
  assert.ok(logs.some((s) => s.includes("retry in 0 ms")));
  assert.ok(!logs.join("\n").includes("secret-password"));
  wifi.associate();
  wifi.succeed("10.0.0.39");
  assert.equal(ev.up, 1);
  assert.equal(info.state, "up");
  assert.equal(info.ip, "10.0.0.39");
  assert.equal(info.attempts, 2);
  assert.equal(info.attemptsLog[1].ip, "10.0.0.39");
  assert.equal(info.firstAttemptAssociated, true);
  assert.ok(info.events.some((e) => e.event === "disconnect" && e.reason === 202));
  assert.ok(info.events.some((e) => e.event === "gotIP" && e.ip === "10.0.0.39"));
  console.log("ok associate then AUTH_FAIL then gotIP on attempt 2 (no scan)");
}

function testFailNeverAssociated() {
  const { wifi, logs, info } = setup();
  wifi.fail();
  const d1 = logs.find((s) => s.startsWith("wifi: disconnect"));
  assert.ok(d1 && d1.includes("unknown") && d1.includes("associated no"), logs.join("\n"));
  assert.equal(info.firstAttemptAssociated, false);
  assert.equal(info.attemptsLog[0].associated, false);
  console.log("ok disconnect without association");
}

function testPreDisconnectAndIdfLog() {
  const diag = new MockWifiDiag();
  const { wifi, logs, ev } = setup({ WifiDiag: diag, preDisconnect: true, idfLog: true });
  assert.equal(diag.logLevel, 3);
  assert.ok(logs.some((s) => s.includes("pre-disconnect before first connect")));
  assert.ok(logs.some((s) => s.includes("idf wifi log level INFO")));
  assert.equal(wifi.disconnectCalls, 1);
  assert.equal(wifi.connectCalls.length, 1, "first connect still happens");
  assert.equal(ev.down, 0, "pre-disconnect must not count as a failed attempt");
  assert.equal(wifi.connectCalls.length, 1);
  wifi.succeed("10.0.0.39");
  assert.equal(ev.up, 1);
  assert.ok(!logs.join("\n").includes("secret-password"));
  console.log("ok preDisconnect and idfLog knobs");
}


function testAttemptTimeout() {
  const { wifi, ev, logs, advance } = setup({ attemptTimeoutMs: 8000 });
  assert.equal(wifi.connectCalls.length, 1);
  advance(7999);
  assert.equal(wifi.disconnectCalls || 0, 0);
  advance(1);
  assert.equal(wifi.disconnectCalls, 1);
  assert.ok(logs.some((s) => s.includes("timed out after 8000 ms")), logs.join("\n"));
  assert.equal(wifi.scanCalls, 0, "first timeout retries immediately, no scan");
  assert.equal(wifi.connectCalls.length, 2);
  wifi.succeed("10.0.0.39");
  assert.equal(ev.up, 1);
  console.log("ok attemptTimeout disconnects and retries immediately");
}

function testRetryMsKnob() {
  const { wifi, logs, advance } = setup({ retryMs: 50 });
  wifi.fail();
  assert.equal(wifi.scanCalls, 0);
  assert.equal(wifi.connectCalls.length, 1);
  assert.ok(logs.some((s) => s.includes("retry in 50 ms")));
  advance(49);
  assert.equal(wifi.connectCalls.length, 1);
  advance(1);
  assert.equal(wifi.connectCalls.length, 2);
  console.log("ok wifiRetryMs knob delays only the first retry");
}

testGcDelta();
testReasonNames();
testRetryBackoffAndScan();
testTimeoutThenLateIp();
testDropAndReconnect();
testIgnoreAlreadyConnectingAndPropertyFilter();
testNoSsid();
testAssociateThenAuthFailThenUp();
testFailNeverAssociated();
testPreDisconnectAndIdfLog();
testAttemptTimeout();
testRetryMsKnob();
console.log("all wifi-session / gc-delta tests passed");

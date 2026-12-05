#!/usr/bin/env node
// Unit tests for wifi-session.js and gc-delta.js (Node; no Moddable).
//   node host/test-wifi-session.js
import assert from "node:assert/strict";
import { startWiFi, nextBackoff, BACKOFF0, BACKOFF_CAP, READY_MS } from "../wifi-session.js";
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
  close() { this.closed = true; }
}
MockWiFi.instances = [];

function setup() {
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
  assert.equal(wifi.scanCalls, 1);
  assert.equal(ev.timeout, 0);
  assert.equal(ev.up, 0);
  // scan complete: SSID visible
  wifi.deliverScan([
    { SSID: "other", channel: 1, RSSI: -80, security: "wpa2_psk" },
    { SSID: "xfinity-475D", channel: 6, RSSI: -62, security: "wpa2_psk" },
    { SSID: "guest", channel: 11, RSSI: -90, security: "none" },
  ]);
  const scanLog = logs.find((s) => s.startsWith("wifi: scan found"));
  assert.ok(scanLog, logs.join("\n"));
  assert.ok(scanLog.includes('ch=6') && scanLog.includes('rssi=-62') && scanLog.includes('security=wpa2_psk'));
  assert.ok(scanLog.includes("2 other network(s)"));
  assert.ok(logs.some((s) => s.includes("hint:") && s.includes("5 GHz") && s.includes("WPA3") && s.includes("mcconfig")));
  assert.ok(!logs.join("\n").includes("secret-password"), "password must not appear in the log");
  assert.equal(info.scan.found, true);
  // first retry after 1 s
  assert.equal(wifi.connectCalls.length, 1);
  advance(999);
  assert.equal(wifi.connectCalls.length, 1);
  advance(1);
  assert.equal(wifi.connectCalls.length, 2);
  wifi.fail();
  assert.equal(wifi.scanCalls, 1); // only once
  advance(2000);
  assert.equal(wifi.connectCalls.length, 3);
  wifi.fail();
  advance(4000);
  assert.equal(wifi.connectCalls.length, 4);
  wifi.fail();
  advance(8000);
  assert.equal(wifi.connectCalls.length, 5);
  wifi.fail();
  advance(10000);
  assert.equal(wifi.connectCalls.length, 6);
  wifi.fail();
  advance(10000);
  assert.equal(wifi.connectCalls.length, 7);
  console.log("ok retry backoff, one scan, no password in logs");
}

function testTimeoutThenLateIp() {
  const { wifi, ev, info, logs, advance } = setup();
  wifi.fail();
  wifi.deliverScan([]);
  const miss = logs.find((s) => s.startsWith("wifi: scan did not find"));
  assert.ok(miss && miss.includes("0 other network(s)"));
  advance(1000); // retry 2
  wifi.fail();
  advance(2000);
  wifi.fail();
  advance(4000);
  wifi.fail();
  // 0 + 1+2+4 = 7s of backoffs after first fail; plus whatever before. readyMs is 20s from start.
  advance(13000); // total 20000 from t0? first connect at 0, fail immediate, scan immediate in mock, retry timers...
  // t=0 connect, fail, scan complete, retry scheduled 1s
  // We already advanced 1+2+4=7s after first scan, plus 13s = 20s. timeout should fire.
  assert.equal(ev.timeout, 1);
  assert.equal(ev.up, 0);
  // still retries after timeout
  const n = wifi.connectCalls.length;
  assert.ok(n >= 4);
  // a later retry succeeds
  if (wifi.connection !== 300) {
    // may be in waiting; advance until a connect is in flight
    advance(10000);
  }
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
  const { wifi, ev, advance } = setup();
  wifi.succeed();
  assert.equal(ev.up, 1);
  wifi.drop();
  assert.equal(ev.down, 1);
  advance(1000);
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

testGcDelta();
testRetryBackoffAndScan();
testTimeoutThenLateIp();
testDropAndReconnect();
testIgnoreAlreadyConnectingAndPropertyFilter();
testNoSsid();
console.log("all wifi-session / gc-delta tests passed");

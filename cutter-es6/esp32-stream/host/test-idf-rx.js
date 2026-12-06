#!/usr/bin/env node
// Host unit test of the v81 IDF RX fix: drainRx must not gate on hardware rxfifo_cnt when
// driver === "idf" (the IDF ISR has already moved bytes into its ring). A paced stream
// that has sent its inflight window must count "ok\n" acks delivered that way.
//   node host/test-idf-rx.js
import assert from "node:assert/strict";
import { rxRequest, drainRx, MAX_DRAIN } from "../rx-drain.js";
import { buildDuck } from "../../es6-cb/bench-cases.js";
import { cutterCbState } from "../../es6-cb/cutter-cb.js";
import { cutterCursor, cursorReset } from "../../es6-cb/cutter-cursor.js";
import { gcodeRing } from "../../es6-cb/gcode-ring.js";
import { uartStream, RUNNING } from "../../es6-cb/uart-stream.js";

function testRxRequest() {
  assert.equal(rxRequest("idf", 0, 64), 64, "idf must try a read when the HW FIFO is empty");
  assert.equal(rxRequest("idf", 8, 64), 64);
  assert.equal(rxRequest("moddable", 0, 64), 0, "moddable must not read when rxfifo_cnt is 0");
  assert.equal(rxRequest("moddable", 10, 64), 10);
  assert.equal(rxRequest("moddable", 100, 64), 64);
  assert.equal(rxRequest("moddable", -1, 64), 64, "unknown count: try a read");
  assert.equal(rxRequest("pty", -1, 64), 64);
  assert.equal(MAX_DRAIN, 512);
  console.log("ok rxRequest");
}

function makeIdfRing(bytes) {
  const q = Array.from(bytes);
  return {
    read(buf) {
      const n = Math.min(buf.length, q.length);
      for (let i = 0; i < n; i++) buf[i] = q.shift();
      return n;
    },
    push(...b) { for (const x of b) q.push(x); },
    get pending() { return q.length; },
  };
}

function testDrainIdfIgnoresHwZero() {
  const ok = [111, 107, 10, 111, 107, 10];          // "ok\nok\n"
  const serial = makeIdfRing(ok);
  const got = [];
  const n = drainRx(serial, {
    driver: "idf",
    getHwRxCount: () => 0,                           // the v80 bug: always 0 once the ISR has run
    buf: new Uint8Array(64),
    deliver: (buf, k) => { for (let i = 0; i < k; i++) got.push(buf[i]); },
  });
  assert.equal(n, 6);
  assert.deepEqual(got, ok);

  const skipped = drainRx(makeIdfRing(ok), {
    driver: "moddable",
    getHwRxCount: () => 0,
    buf: new Uint8Array(64),
    deliver: () => { throw new Error("moddable must not read when rxfifo_cnt is 0"); },
  });
  assert.equal(skipped, 0);
  console.log("ok drainRx idf vs moddable");
}

function testPacedAcksAdvance() {
  const { block, printer } = buildDuck();
  const st = cutterCbState(block);
  const cursor = cutterCursor(st);
  cursorReset(cursor);

  let clock = 0;
  const tasks = [];
  const later = [];
  const sent = [];
  const io = {
    write(pos, k) {
      const b = ring.buf;
      for (let i = 0; i < k; i++) sent.push(b[pos + i]);
      return true;
    },
    defer: (fn) => tasks.push(fn),
    later: (fn, ms) => later.push({ fn, at: clock + ms }),
    now: () => clock,
  };
  const ring = gcodeRing(printer, cursor, { ring: 2048, now: io.now });
  const s = uartStream(ring, io, { mode: "paced", inflight: 4, sliceMs: 5, hash: false });
  s.start();
  assert.equal(s.state, RUNNING);

  const step = () => {
    clock += 1;
    const n = tasks.length;
    for (let i = 0; i < n; i++) tasks.shift()();
    for (let i = later.length - 1; i >= 0; i--) {
      if (later[i].at <= clock) { const fn = later[i].fn; later.splice(i, 1); fn(); }
    }
  };
  for (let i = 0; i < 200 && s.stats().lines < 4; i++) step();
  const atStall = s.stats();
  assert.equal(atStall.lines, 4, "inflight window should have gone out: " + atStall.lines);
  assert.equal(atStall.acks, 0);
  const linesAtStall = atStall.lines;

  // printer replies "ok\n" four times; they sit in the IDF ring, hardware rxfifo_cnt stays 0
  const reply = [];
  for (let i = 0; i < 4; i++) reply.push(111, 107, 10);
  const idf = makeIdfRing(reply);
  const hwRxCount = () => 0;
  const n = drainRx(idf, {
    driver: "idf",
    getHwRxCount: hwRxCount,
    buf: new Uint8Array(64),
    deliver: (buf, k) => s.readable(buf, k),
  });
  assert.equal(n, 12);
  assert.equal(s.stats().acks, 4, "paced acks must advance when IDF ring has ok\\n and rxfifo_cnt is 0");

  for (let i = 0; i < 200 && s.stats().lines <= linesAtStall; i++) step();
  assert.ok(s.stats().lines > linesAtStall, "stream must send more lines after the acks: " + s.stats().lines);

  // the v80 path: same bytes waiting, but a drain gated like driver=moddable on rxfifo_cnt=0
  const s2acks = (() => {
    const idf2 = makeIdfRing(reply);
    let acks = 0;
    const got = [];
    drainRx(idf2, {
      driver: "moddable",
      getHwRxCount: () => 0,
      buf: new Uint8Array(64),
      deliver: (buf, k) => { for (let i = 0; i < k; i++) got.push(buf[i]); acks++; },
    });
    return { acks, got: got.length };
  })();
  assert.equal(s2acks.got, 0, "the v80 gate would have dropped the acks");
  console.log("ok paced acks advance with driver=idf and rxfifo_cnt=0");
}

testRxRequest();
testDrainIdfIgnoresHwZero();
testPacedAcksAdvance();
console.log("all idf-rx tests passed");

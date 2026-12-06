#!/usr/bin/env node
// Host unit test of the v86 receive counters: bytes are counted once, at the read, even when deliver
// (stream.readable -> pump -> write) re-enters drainRx; the buffer handed to deliver is a copy that
// cannot be overwritten by a nested read; rxCallback + rxPolled === capture total; nested attempts are counted.
//   node host/test-rx-counters.js
import assert from "node:assert/strict";
import { drainRx, makeRxLoop, makeRxCapture, MAX_DRAIN } from "../rx-drain.js";

function makeSerial(bytes) {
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

function testDeferredStageIsStable() {
  const serial = makeSerial([1, 2, 3, 4, 5, 6]);
  const buf = new Uint8Array(3);
  const seen = [];
  // unguarded mid-loop deliver, same buf: a nested read during deliver overwrites what deliver is looking at
  drainRx(serial, {
    driver: "idf", buf,
    deliver(b, n) {
      const snap = Array.from(b.subarray(0, n));
      // a nested drain into the same buf (what serial-io used to allow)
      drainRx(serial, { driver: "idf", buf, deliver() {} });
      seen.push({ snap, afterNest: Array.from(b.subarray(0, n)) });
    },
  });
  assert.equal(seen.length, 1, "the first deliver's nested drain ate the rest, so only one outer deliver ran");
  assert.deepEqual(seen[0].snap, [1, 2, 3]);
  assert.notDeepEqual(seen[0].afterNest, [1, 2, 3], "shared buf was overwritten mid-deliver (the hazard v86 removes)");

  const serial2 = makeSerial([1, 2, 3, 4, 5, 6]);
  const cap = makeRxCapture(16, 8);
  const counts = { callback: 0, polled: 0, nested: 0 };
  const got = [];
  const loop = makeRxLoop({
    serial: serial2, driver: "idf", buf: new Uint8Array(3), capture: cap, counts,
    deliver(b, n) {
      got.push(Array.from(b.subarray(0, n)));
      const before = Array.from(b.subarray(0, n));
      const inner = loop.drain("poll");
      assert.equal(inner, 0);
      assert.deepEqual(Array.from(b.subarray(0, n)), before, "staged copy is stable during deliver");
    },
  });
  const n = loop.drain("callback");
  assert.equal(n, 6);
  assert.deepEqual(got, [[1, 2, 3, 4, 5, 6]], "one deliver after the whole drain, with every byte");
  assert.equal(counts.callback, 6);
  assert.equal(counts.polled, 0);
  assert.equal(counts.nested, 1);
  assert.equal(cap.c.total, 6);
  assert.equal(counts.callback + counts.polled, cap.c.total);
  console.log("ok staged copy is stable; nested drain is refused and not double-counted");
}

function testAttributionAndMatch() {
  const serial = makeSerial([]);
  const cap = makeRxCapture(256, 64);
  const counts = { callback: 0, polled: 0, nested: 0 };
  const loop = makeRxLoop({ serial, driver: "idf", buf: new Uint8Array(64), capture: cap, counts, deliver() {} });
  const ok = [111, 107, 10];
  for (let a = 0; a < 59; a++) {
    serial.push(...ok);
    loop.drain("callback");
    loop.drain("poll"); loop.drain("poll");          // empty polls, like the 5 ms timer
  }
  assert.equal(cap.c.total, 59 * 3);
  assert.equal(counts.callback, 59 * 3);
  assert.equal(counts.polled, 0);
  assert.equal(counts.nested, 0);
  assert.equal(counts.callback + counts.polled, cap.c.total);

  // bytes that arrive only between polls (no callback)
  serial.push(...ok, ...ok);
  loop.drain("poll");
  assert.equal(counts.polled, 6);
  assert.equal(counts.callback + counts.polled, cap.c.total);
  console.log("ok attribution (callback vs poll) and callback+polled === capture total");
}

function testNestedCallbackDoesNotDoubleCount() {
  // deliver -> pump -> write -> onReadable (the suspected hardware path)
  const serial = makeSerial([]);
  const cap = makeRxCapture(256, 64);
  const counts = { callback: 0, polled: 0, nested: 0 };
  let extra = 0;
  const loop = makeRxLoop({
    serial, driver: "idf", buf: new Uint8Array(64), capture: cap, counts,
    deliver() {
      extra += 3;
      serial.push(111, 107, 10);          // a write that is immediately echoed
      loop.drain("callback");             // nested onReadable
      loop.drain("poll");                 // nested poll()
    },
  });
  serial.push(111, 107, 10);
  loop.drain("callback");
  assert.equal(counts.nested, 2);
  assert.equal(cap.c.total, 3, "the echoed bytes stay in the FIFO for the next top-level drain");
  assert.equal(counts.callback, 3);
  assert.equal(counts.polled, 0);
  // the next top-level drain picks them up once
  loop.drain("callback");
  assert.equal(cap.c.total, 6);
  assert.equal(counts.callback, 6);
  assert.equal(counts.callback + counts.polled, cap.c.total);
  console.log("ok nested onReadable/poll during deliver: bytes counted once, then drained on the next call");
}

function testOldCallerPatternIsGone() {
  // the v85 pattern `rxCallback += drainRx()` on top of an inner increment would double-count; makeRxLoop
  // is the only incrementer, so doing that again would be a test bug, not a product bug. Check we didn't.
  const serial = makeSerial([1, 2, 3]);
  const cap = makeRxCapture(8, 4);
  const counts = { callback: 0, polled: 0, nested: 0 };
  const loop = makeRxLoop({ serial, driver: "idf", buf: new Uint8Array(64), capture: cap, counts, deliver() {} });
  const n = loop.drain("callback");
  assert.equal(n, 3);
  assert.equal(counts.callback, 3);
  assert.notEqual(counts.callback, 6);
  console.log("ok drain return is the byte count and is not added a second time by the loop itself");
}

function testLimitAndEmpty() {
  const big = Array.from({ length: 600 }, (_, i) => i & 0xff);
  const serial = makeSerial(big);
  const cap = makeRxCapture(256, 64);
  const counts = { callback: 0, polled: 0, nested: 0 };
  const info = { limitHits: 0 };
  const loop = makeRxLoop({ serial, driver: "idf", buf: new Uint8Array(64), capture: cap, counts, info, deliver() {} });
  const n = loop.drain("poll");
  assert.equal(n, MAX_DRAIN);
  assert.equal(info.limitHits, 1);
  assert.equal(counts.polled, MAX_DRAIN);
  assert.equal(loop.drain("poll"), 600 - MAX_DRAIN);
  assert.equal(counts.polled, 600);
  assert.equal(loop.drain("poll"), 0);
  assert.equal(cap.c.total, 600);
  console.log("ok MAX_DRAIN bound and empty drain");
}

testDeferredStageIsStable();
testAttributionAndMatch();
testNestedCallbackDoesNotDoubleCount();
testOldCallerPatternIsGone();
testLimitAndEmpty();
console.log("all rx-counters tests passed");

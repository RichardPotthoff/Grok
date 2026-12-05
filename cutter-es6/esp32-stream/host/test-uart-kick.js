#!/usr/bin/env node
// Host unit test (Node): a Serial whose onWritable never fires, and whose write throws
// "output full" when more than 128 bytes are pending (the ESP32 FIFO). The 8 ms kick in
// uart-stream.js plus serial-io-style catching must still deliver the whole duck file.
//   node host/test-uart-kick.js
import assert from "node:assert/strict";
import { buildDuck } from "../../es6-cb/bench-cases.js";
import { cutterCbState } from "../../es6-cb/cutter-cb.js";
import { cutterCursor, cursorReset } from "../../es6-cb/cutter-cursor.js";
import { gcodeRing } from "../../es6-cb/gcode-ring.js";
import { uartStream, RUNNING } from "../../es6-cb/uart-stream.js";

// same helpers as serial-io.js (that file imports embedded:io/serial, which Node cannot load)
function errorText(e) {
  if (e == null) return "";
  if (typeof e === "string") return e;
  if (e.message) return String(e.message);
  return String(e);
}
function isOutputFull(e) {
  const s = errorText(e);
  return s.indexOf("output full") >= 0 || s.indexOf("would overflow") >= 0;
}

function testIsOutputFull() {
  assert.equal(isOutputFull("output full"), true);
  assert.equal(isOutputFull(new Error("output full")), true);
  assert.equal(isOutputFull(new Error("would overflow")), true);
  assert.equal(isOutputFull(new Error("invalid format")), false);
  assert.equal(errorText(new Error("output full")).indexOf("output full") >= 0, true);
  console.log("ok isOutputFull");
}

function wrapWrite(throwingWrite) {
  return function (pos, k) {
    try { throwingWrite(pos, k); return true; }
    catch (e) {
      if (isOutputFull(e)) return false;
      throw e;
    }
  };
}

function run(mode) {
  const { block, printer } = buildDuck();
  const st = cutterCbState(block);
  const cursor = cutterCursor(st);
  cursorReset(cursor);

  let clock = 0;
  const later = [];
  const tasks = [];
  const FIFO = 128, DRAIN_PER_MS = 16;   // ~115200 baud is ~11.5 B/ms; a bit faster is fine
  let pending = 0;
  const sent = [];
  const pendingBytes = [];

  function drain(ms) {
    let n = Math.min(pending, Math.floor(ms * DRAIN_PER_MS));
    pending -= n;
    while (n-- > 0) sent.push(pendingBytes.shift());
  }

  const throwingWrite = (pos, k) => {
    if (pending + k > FIFO) throw new Error("output full");
    const buf = ring.buf;
    for (let i = 0; i < k; i++) pendingBytes.push(buf[pos + i]);
    pending += k;
    return true;
  };

  const io = {
    write: wrapWrite(throwingWrite),
    defer: (fn) => tasks.push(fn),
    later: (fn, ms) => later.push({ fn, at: clock + ms }),
    now: () => clock,
  };

  const ring = gcodeRing(printer, cursor, { ring: 2048, now: io.now });
  let done = null;
  const OK = new Uint8Array([111, 107, 10]);
  const s = uartStream(ring, io, {
    mode, inflight: 4, sliceMs: 5, kickMs: 8, hash: true,
    onDone: (st) => { done = st; },
  });
  s.start();
  assert.equal(s.state, RUNNING);

  let turns = 0, acks = 0;
  while (!done && turns < 2e6) {
    turns++;
    const step = 1;
    clock += step;
    drain(step);
    if (mode === "paced") {
      // release ok for each complete line already drained, like a fast printer
      while (acks < countLines(sent) && acks < ring.lines) {
        s.readable(OK, 3);
        acks++;
      }
    }
    const n = tasks.length;
    for (let i = 0; i < n; i++) tasks.shift()();
    for (let i = later.length - 1; i >= 0; i--) {
      if (later[i].at <= clock) { const fn = later[i].fn; later.splice(i, 1); fn(); }
    }
  }
  drain(1000);
  assert.ok(done, mode + " did not finish in " + turns + " turns");
  assert.equal(done.onWritable, 0, "onWritable must never have fired");
  assert.ok(done.writes > 0, "expected writes");
  assert.ok(done.bytes > 0 && done.lines > 0);
  // fnv of received bytes
  let h = 0x811c9dc5;
  for (let i = 0; i < sent.length; i++) h = Math.imul(h ^ sent[i], 0x01000193);
  const fnvRx = (h >>> 0).toString(16).padStart(8, "0");
  assert.equal(fnvRx, done.fnv);
  assert.equal(sent.length, done.bytes);
  return { mode, turns, writes: done.writes, refused: done.refused, bytes: done.bytes, lines: done.lines, fnv: done.fnv, onWritable: done.onWritable };
}

function countLines(arr) {
  let n = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i] === 10) n++;
  return n;
}

testIsOutputFull();
const free = run("free");
console.log("ok kick free", JSON.stringify(free));
const paced = run("paced");
console.log("ok kick paced", JSON.stringify(paced));
assert.equal(free.fnv, paced.fnv);
console.log("all uart-kick tests passed, checksum", free.fnv);

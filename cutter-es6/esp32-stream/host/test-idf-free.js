#!/usr/bin/env node
// Host test: a simulated IDF UART (TX ring, non-throwing partial writes, 0 when full)
// must deliver the whole duck in free mode at 115200 with the reference checksum,
// and uart-stream must also survive a throwing "output full" writer (the pre-v83 idf wrapper).
//   node host/test-idf-free.js
import assert from "node:assert/strict";
import { buildDuck } from "../../es6-cb/bench-cases.js";
import { cutterCbState } from "../../es6-cb/cutter-cb.js";
import { cutterCursor, cursorReset } from "../../es6-cb/cutter-cursor.js";
import { gcodeRing } from "../../es6-cb/gcode-ring.js";
import { uartStream, RUNNING } from "../../es6-cb/uart-stream.js";
import { gcodeTo } from "../../es6-cb/bench-drains.js";
import { Hasher } from "../../es6-cb/bench-util.js";

const BAUD = 115200;
const BYTES_PER_MS = BAUD / 10; // 8N1 = 10 bit times / byte

function refDuck() {
  const h = new Hasher();
  gcodeTo("duck", "gen", (l) => h.add(l));
  return h;
}

function run({ mode, ringSize, txRing, throwOnFull, onWritable }) {
  const { block, printer } = buildDuck();
  const cursor = cutterCursor(cutterCbState(block));
  cursorReset(cursor);

  let clock = 0;
  const later = [];
  const tasks = [];
  let pending = 0;
  const pendingBytes = [];
  const sent = [];
  let partials = 0, zeros = 0, throws = 0, uncaught = 0;

  function drain(ms) {
    let n = Math.min(pending, Math.floor(ms * BYTES_PER_MS));
    pending -= n;
    while (n-- > 0) sent.push(pendingBytes.shift());
  }

  function write(pos, k) {
    const room = txRing - pending;
    if (throwOnFull && k > room) {
      throws++;
      throw new Error("output full");
    }
    if (room <= 0) { zeros++; return 0; }
    const n = k > room ? room : k;
    if (n < k) partials++;
    const buf = ring.buf;
    for (let i = 0; i < n; i++) pendingBytes.push(buf[pos + i]);
    pending += n;
    return n;
  }

  const io = {
    write,
    defer: (fn) => tasks.push(fn),
    later: (fn, ms) => later.push({ fn, at: clock + ms }),
    now: () => clock,
  };

  const ring = gcodeRing(printer, cursor, { ring: ringSize, now: io.now });
  let done = null;
  const OK = new Uint8Array([111, 107, 10]);
  const s = uartStream(ring, io, {
    mode, inflight: 4, sliceMs: 5, kickMs: 8, hash: true,
    onDone: (st) => { done = st; },
  });
  s.start();
  assert.equal(s.state, RUNNING);

  let turns = 0, acks = 0;
  while (!done && turns < 5e6) {
    turns++;
    clock += 1;
    drain(1);
    if (onWritable && pending < txRing * 0.25) s.writable(txRing - pending);
    if (mode === "paced") {
      while (acks < countLines(sent) && acks < ring.lines) {
        s.readable(OK, 3);
        acks++;
      }
    }
    const n = tasks.length;
    for (let i = 0; i < n; i++) {
      try { tasks.shift()(); }
      catch (e) { uncaught++; throw e; }
    }
    for (let i = later.length - 1; i >= 0; i--) {
      if (later[i].at <= clock) {
        const fn = later[i].fn;
        later.splice(i, 1);
        try { fn(); }
        catch (e) { uncaught++; throw e; }
      }
    }
  }
  drain(1000);
  assert.ok(done, mode + " did not finish in " + turns + " turns");
  assert.equal(uncaught, 0, "uncaught exception in a timer/callback");
  assert.equal(done.writeErrors || 0, 0);
  let h = 0x811c9dc5;
  for (let i = 0; i < sent.length; i++) h = Math.imul(h ^ sent[i], 0x01000193);
  const fnvRx = (h >>> 0).toString(16).padStart(8, "0");
  assert.equal(fnvRx, done.fnv, "rx fnv vs stream hash");
  assert.equal(sent.length, done.bytes);
  return {
    mode, txRing, throwOnFull, turns, writes: done.writes, refused: done.refused,
    bytes: done.bytes, lines: done.lines, fnv: done.fnv, partials, zeros, throws, uncaught,
  };
}

function countLines(arr) {
  let n = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i] === 10) n++;
  return n;
}

const ref = refDuck();
assert.equal(ref.hex(), "6b7c6f19");

const cases = [
  { mode: "free", ringSize: 2048, txRing: 1024, throwOnFull: false, onWritable: false }, // real IDF TX ring
  { mode: "free", ringSize: 2048, txRing: 100, throwOnFull: false, onWritable: false },   // force many partials
  { mode: "free", ringSize: 2048, txRing: 256, throwOnFull: true, onWritable: false },   // pre-v83 throwing wrapper
  { mode: "paced", ringSize: 2048, txRing: 1024, throwOnFull: false, onWritable: false },
  { mode: "free", ringSize: 2048, txRing: 1024, throwOnFull: false, onWritable: true },
];

for (const c of cases) {
  const r = run(c);
  assert.equal(r.fnv, ref.hex(), c.mode + " checksum");
  assert.equal(r.bytes, ref.bytes);
  assert.equal(r.lines, ref.lines);
  assert.equal(r.uncaught, 0);
  if (!c.throwOnFull && c.txRing === 100) {
    assert.ok(r.partials > 0, "expected partial writes on a small TX ring");
    assert.ok(r.zeros > 0, "expected 0-byte accepts when the ring is full");
  }
  if (c.throwOnFull) assert.ok(r.throws > 0 && r.refused > 0, "throwing writer should have been refused and retried");
  console.log("ok", JSON.stringify(r));
}
console.log("all idf-free tests passed, checksum", ref.hex(), "lines", ref.lines, "bytes", ref.bytes);

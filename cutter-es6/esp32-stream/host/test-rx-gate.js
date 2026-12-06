#!/usr/bin/env node
// Host test of v87: (1) a count that lags the pointers by 2 (hardware, rxfix=0 after a port reopen): the default pointer gate
// gets every byte, the old rxfifo_cnt gate strands 2; (2) flushRx() throws away leftovers by the pointers, bounded;
// (3) the paced ack watchdog in uart-stream.js (missing acks at the end, stall warnings, stuck abort); (4) mismatch line / conf1.
//   node host/test-rx-gate.js
import assert from "node:assert/strict";
import { drainRx, makeRxGate, makeRxCapture, flushRx, mismatchLine, conf1Decode, rxAvailFixed, rxInfoDecode } from "../rx-drain.js";
import { buildDuck } from "../../es6-cb/bench-cases.js";
import { cutterCbState } from "../../es6-cb/cutter-cb.js";
import { cutterCursor, cursorReset } from "../../es6-cb/cutter-cursor.js";
import { gcodeRing } from "../../es6-cb/gcode-ring.js";
import { uartStream, RUNNING, DONE_STATE, STOPPED } from "../../es6-cb/uart-stream.js";

/** 128 B RX FIFO whose rxfifo_cnt shows `offset` less than the pointer difference (floor 0), as seen on hardware */
function makeUart(offset) {
  const mem = new Uint8Array(128), s = { rd: 0, wr: 0, count: 0 };
  const shown = () => Math.max(0, s.count - offset);
  const info = () => (shown() & 0xff) | (s.rd << 8) | (s.wr << 19);
  return {
    s, rxInfo: info, rxCount: () => shown(),
    push(bytes) { for (const b of bytes) { if (s.count >= 128) break; mem[s.wr] = b; s.wr = (s.wr + 1) % 128; s.count++; } },
    /** xs_serial_read: reads what the POINTERS say (uart_ll_get_rxfifo_len), as stock Moddable and serial-fixed do */
    serial: {
      read(buf) {
        const i = rxInfoDecode(info()), avail = rxAvailFixed(i.cnt, i.rd, i.wr);
        if (avail === 0) return undefined;
        const req = Math.min(buf.length, avail);
        for (let k = 0; k < req; k++) { buf[k] = mem[s.rd]; s.rd = (s.rd + 1) % 128; s.count--; }
        return req;
      },
    },
  };
}
function runAcks({ driver, rxFix, offset, acks = 59 }) {
  const u = makeUart(offset), cap = makeRxCapture(256, 64), got = [];
  const gate = makeRxGate(driver, rxFix, u.rxInfo, u.rxCount);
  const buf = new Uint8Array(64);
  const drain = () => drainRx(u.serial, { driver, getHwRxCount: gate, buf, deliver: (b, n) => { for (let i = 0; i < n; i++) got.push(b[i]); }, info: {}, capture: cap, getRxInfo: u.rxInfo });
  for (let a = 0; a < acks; a++) { u.push([111, 107, 10]); drain(); drain(); drain(); }   // callback + two 5 ms polls
  return { got, cap, u, text: String.fromCharCode(...got) };
}

function testLaggingCountByTwo() {
  for (const driver of ["moddable", "moddablefix"]) {
    const good = runAcks({ driver, rxFix: 1, offset: 2 });
    assert.equal(good.text, "ok\n".repeat(59), driver + " default gate");
    assert.equal(good.u.s.count, 0);
    assert.equal(good.cap.c.stranded, 0);
    assert.ok(good.cap.c.mismatch > 0 && good.cap.c.maxOffset === 2 && good.cap.c.first === 0, JSON.stringify(good.cap.c));
    assert.ok(/mismatch \d+\/\d+ reads maxOffset 2 lastOffset 0 stranded 0 first read #0 cnt1 rd0 wr3/.test(mismatchLine(good.cap.c)), mismatchLine(good.cap.c));
    const old = runAcks({ driver, rxFix: 0, offset: 2 });
    assert.equal(old.got.length, 59 * 3 - 2, driver + " old gate strands 2 bytes");
    assert.equal(old.text, ("ok\n".repeat(59)).slice(0, -2), "the last ack's 'k\\n' never arrives");
    assert.equal(old.u.s.count, 2, "2 bytes left in the FIFO");
    assert.equal(old.cap.c.stranded > 0, true);
    assert.equal(old.cap.c.lastOffset, 2);
    // no offset: both gates exact
    assert.equal(runAcks({ driver, rxFix: 0, offset: 0 }).text, "ok\n".repeat(59));
    assert.equal(runAcks({ driver, rxFix: 1, offset: 0 }).cap.c.mismatch, 0);
  }
  console.log("ok count lagging the pointers by 2: default gate exact, old gate strands 2");
}

function testFlush() {
  // v86 hardware: the stranded 'k\n' was the first thing the next run read
  const old = runAcks({ driver: "moddablefix", rxFix: 0, offset: 2 });
  assert.equal(old.u.s.count, 2);
  const f = flushRx(old.u.serial, { driver: "moddablefix", buf: new Uint8Array(64), getRxInfo: old.u.rxInfo });
  assert.equal(f.discarded, 2); assert.equal(f.reads, 1); assert.equal(f.residual, 0);
  assert.equal(f.before.cnt, 0); assert.equal(f.before.wr - f.before.rd, 2);
  assert.equal(f.after.rd, f.after.wr);
  // nothing to flush
  const again = flushRx(old.u.serial, { driver: "moddablefix", buf: new Uint8Array(64), getRxInfo: old.u.rxInfo });
  assert.equal(again.discarded, 0); assert.equal(again.reads, 0);
  // a bigger leftover, small buffer: several reads, pointers equal afterwards
  const u = makeUart(2); u.push(Array.from({ length: 100 }, (_, i) => i));
  const g = flushRx(u.serial, { driver: "moddable", buf: new Uint8Array(16), getRxInfo: u.rxInfo });
  assert.equal(g.discarded, 100); assert.equal(g.reads, 7); assert.equal(g.after.rd, g.after.wr);
  // stale count with equal pointers: nothing readable, reported
  const st = { read() { throw new Error("must not read"); } };
  const sf = flushRx(st, { driver: "moddable", buf: new Uint8Array(16), getRxInfo: () => 5 | (9 << 8) | (9 << 19) });
  assert.equal(sf.discarded, 0); assert.equal(sf.staleCnt, 5); assert.equal(sf.reads, 0);
  // bytes that keep arriving: bounded
  let calls = 0;
  const endless = { read(b) { calls++; return b.length; } };
  const ef = flushRx(endless, { driver: "moddable", buf: new Uint8Array(16), getRxInfo: () => 0 | (0 << 8) | (50 << 19), maxReads: 5 });
  assert.equal(calls, 5); assert.equal(ef.discarded, 80); assert.ok(ef.residual > 0);
  // no hardware info (host / idf): read until the port says nothing
  const q = [4, 3, 0];
  const h = flushRx({ read(b) { return q.shift() || undefined; } }, { driver: "idf", buf: new Uint8Array(8), getRxInfo: () => 0 });
  assert.equal(h.discarded, 7);
  console.log("ok flush: by the pointers, bounded, stale count reported");
}

// ---- ack watchdog ----
function runStream({ ackUntilLine = Infinity, stallFrom = -1, stallMs = 0, opts = {}, maxTurns = 4e6, stopAfterWarn = false }) {
  const { block, printer } = buildDuck();
  const cursor = cutterCursor(cutterCbState(block));
  cursorReset(cursor);
  let clock = 0;
  const later = [], tasks = [], warns = [];
  let sentLines = 0, acked = 0, stalledUntil = -1;
  const io = {
    write(pos, k) { for (let i = 0; i < k; i++) if (ring.buf[pos + i] === 10) sentLines++; return true; },
    defer: (fn) => tasks.push(fn), later: (fn, ms) => later.push({ fn, at: clock + ms }), now: () => clock,
    warn: (text, d) => warns.push({ text, d }), diag: () => ({ cnt: 0, rd: 7, wr: 9, avail: 2, offset: 2 }),
  };
  const ring = gcodeRing(printer, cursor, { ring: 2048, now: io.now });
  let done = null;
  const s = uartStream(ring, io, { mode: "paced", inflight: 4, sliceMs: 5, kickMs: 8, hash: false, ...opts, onDone: (st) => { done = st; } });
  s.start();
  const OK = new Uint8Array([111, 107, 10]);
  let turns = 0;
  while (!done && turns++ < maxTurns) {
    clock++;
    if (stallFrom >= 0 && acked >= stallFrom && stalledUntil < 0 && stallMs > 0) stalledUntil = clock + stallMs;
    if (clock >= stalledUntil) {
      while (acked < sentLines && acked < ackUntilLine && !(stallFrom >= 0 && acked === stallFrom && clock < stalledUntil)) { s.readable(OK, 3); acked++; }
    }
    const n = tasks.length;
    for (let i = 0; i < n; i++) tasks.shift()();
    for (let i = later.length - 1; i >= 0; i--) if (later[i].at <= clock) { const fn = later[i].fn; later.splice(i, 1); fn(); }
  }
  return { done, warns, clock, sentLines, acked, ring, turns };
}

function testAckTimeoutEnd() {
  // all lines sent, the printer never answers the last 2
  const total = runStream({ ackUntilLine: Infinity }).ring.lines;
  const r = runStream({ ackUntilLine: 0 });   // the printer never answers: the first window of 4 lines is never acked -> "stuck" after 60 s
  assert.ok(r.done && r.done.state === STOPPED && /^stuck: /.test(r.done.warning) && r.done.acks === 0, JSON.stringify(r.done));
  const e = runStream({ ackUntilLine: total - 2, opts: { ackTimeoutMs: 5000 } });
  assert.ok(e.done, "ends instead of hanging");
  assert.equal(e.done.state, DONE_STATE);
  assert.equal(e.done.missingAcks, 2);
  assert.equal(e.done.acks, total - 2);
  assert.ok(/^missing acks: 2 \(all \d+ lines sent, \d+ acked, no ack for \d+ ms\)/.test(e.done.warning), e.done.warning);
  assert.ok(e.done.warning.includes('"avail":2'), "FIFO state in the warning");
  assert.deepEqual(e.done.fifoAtWarn, { cnt: 0, rd: 7, wr: 9, avail: 2, offset: 2 });
  assert.equal(e.warns.length, 1); assert.equal(e.warns[0].text, e.done.warning);
  // timing: ended about 5 s (not much more) after the last write
  const idle = Number(/no ack for (\d+) ms/.exec(e.done.warning)[1]);
  assert.ok(idle >= 5000 && idle < 5700, "idle " + idle);
  // configurable: 1 s
  const e1 = runStream({ ackUntilLine: total - 1, opts: { ackTimeoutMs: 1000 } });
  assert.equal(e1.done.missingAcks, 1);
  assert.ok(Number(/no ack for (\d+) ms/.exec(e1.done.warning)[1]) < 1700);
  // a complete run is untouched
  const ok = runStream({});
  assert.equal(ok.done.state, DONE_STATE); assert.equal(ok.done.missingAcks, 0); assert.equal(ok.done.warning, undefined); assert.equal(ok.warns.length, 0);
  assert.equal(ok.done.acks, total);
  console.log(`ok ack timeout at the end: done with "${e.done.warning.slice(0, 40)}..." after ${idle} ms, ${total} lines`);
}

function testAckStallMidStream() {
  // 7 s without ack in the middle: one warning (with the FIFO), no abort, stream completes
  const m = runStream({ stallFrom: 1000, stallMs: 7000, opts: { ackTimeoutMs: 5000 } });
  assert.equal(m.done.state, DONE_STATE); assert.equal(m.done.missingAcks, 0);
  assert.equal(m.done.ackWarnings, 1);
  assert.equal(m.warns.length, 1);
  assert.ok(/^no ack for \d+ ms: \d+ lines outstanding, \d+ acks/.test(m.warns[0].text), m.warns[0].text);
  assert.equal(m.warns[0].d.avail, 2);
  // a 12 s stall warns at 5 s and again at 10 s (2x), still no abort
  const m2 = runStream({ stallFrom: 1000, stallMs: 12000, opts: { ackTimeoutMs: 5000 } });
  assert.equal(m2.done.state, DONE_STATE); assert.equal(m2.done.ackWarnings, 2);
  // clearly stuck: no ack for 20 s with stuckMs 20000 -> stopped
  const st = runStream({ stallFrom: 500, stallMs: 1e9, opts: { ackTimeoutMs: 5000, stuckMs: 20000 } });
  assert.equal(st.done.state, STOPPED);
  assert.ok(/^stuck: no ack for \d+ ms with \d+ lines outstanding/.test(st.done.warning), st.done.warning);
  // stuckMs 0 = never abort: 30 s stall still completes
  const nv = runStream({ stallFrom: 500, stallMs: 30000, opts: { ackTimeoutMs: 5000, stuckMs: 0 } });
  assert.equal(nv.done.state, DONE_STATE); assert.ok(nv.done.ackWarnings >= 3);
  // ackTimeoutMs 0 disables the watchdog (old behaviour: nothing ends the stream)
  const off = runStream({ ackUntilLine: 100, opts: { ackTimeoutMs: 0 }, maxTurns: 200000 });
  assert.equal(off.done, null); assert.equal(off.warns.length, 0);
  console.log("ok ack stall mid-stream: warning with FIFO state, abort only when stuck, 0 disables");
}

function testConf() {
  assert.deepEqual(conf1Decode(0x01006060 | 0), { full: 0x60, tout: 1, toutEn: 0 });
  assert.deepEqual(conf1Decode((0x78 | (10 << 24) | (1 << 31)) | 0), { full: 0x78, tout: 10, toutEn: 1 });
  assert.equal(mismatchLine(makeRxCapture().c), "count-vs-pointer: n/a");
  console.log("ok conf1 decode / mismatch line");
}

// main.js genTest: stop test is per produce() step; where a step ends depends on the clock -> 98378 B / 3492 lines vs 98348 B / 3491 lines
function genRun(tick) {
  const { block, printer } = buildDuck();
  const cursor = cutterCursor(cutterCbState(block)); cursorReset(cursor);
  let t = 0;
  const g = gcodeRing(printer, cursor, { ring: 2048, now: () => (t += tick) });
  const out = [];
  for (let guard = 0; guard < 1e6; guard++) {
    g.produce(t + 5);
    const n = g.ready(), c = g.consumed;
    for (let i = 0; i < n; i++) out.push(g.buf[(c + i) % g.R]);
    g.consume(n);
    if (g.produced >= 98304) break;
  }
  return { bytes: g.produced, lines: g.lines, out };
}
function testGenOvershoot() {
  const a = genRun(0), b = genRun(0.4), c = genRun(1.3);
  const k = Math.min(a.out.length, b.out.length, c.out.length);
  for (let i = 0; i < k; i++) assert.ok(a.out[i] === b.out[i] && a.out[i] === c.out[i], "G-code differs at " + i);
  assert.ok(new Set([a.bytes, b.bytes, c.bytes]).size > 1, "stop point depends on the clock: " + [a.bytes, b.bytes, c.bytes]);
  for (const r of [a, b, c]) assert.ok(r.bytes >= 98304 && r.bytes - 98304 < 2048 + 64);
  console.log(`ok genTest stop point depends on the clock, content identical: ${a.bytes}/${a.lines}, ${b.bytes}/${b.lines}, ${c.bytes}/${c.lines}`);
}

testGenOvershoot(); testLaggingCountByTwo(); testFlush(); testConf(); testAckTimeoutEnd(); testAckStallMidStream();
console.log("all rx-gate tests passed");

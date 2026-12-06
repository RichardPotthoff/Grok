#!/usr/bin/env node
// Host unit test of the v85 receive path: a simulated classic-ESP32 RX FIFO (128 B ring, read / write pointers, an
// rxfifo_cnt register that is "not credible" after APB reads, IDF's uart_ll_get_rxfifo_len semantics) behind the real
// rx-drain.js loop. The suspected hardware behaviour (v84: ~36 phantom bytes per 3-byte "ok\n" with driver=moddablefix):
// after the last byte is read rxfifo_cnt still shows the old value for a while, the pointers are equal, IDF's count says
// "full" (128) and the drain loop keeps reading stale FIFO memory.
//   node host/test-rx-fifo.js
import assert from "node:assert/strict";
import { drainRx, makeRxGate, makeRxCapture, rxAvailStock, rxAvailFixed, rxInfoDecode, MAX_DRAIN } from "../rx-drain.js";

/**
 * model: after a read that really took bytes, rxfifo_cnt keeps showing the value from before that read until `lag` more register
 * polls have happened (reads of an empty FIFO do not restart that); a rising count is visible at once.
 * lag = Infinity: a fall is only visible after the next arrival.
 * advanceOnEmpty: false = a read of an empty FIFO returns the stale byte and leaves the read pointer alone; true = the pointer moves on.
 */
function makeUart({ lagPolls = 0, advanceOnEmpty = false } = {}) {
  const mem = new Uint8Array(128), s = { rd: 0, wr: 0, count: 0, stale: -1, polls: 0 };
  const shown = () => (s.stale >= 0 && s.polls < lagPolls ? Math.max(s.count, s.stale) : (s.stale = -1, s.count));
  const info = () => { s.polls++; return (shown() & 0xff) | (s.rd << 8) | (s.wr << 19); };
  return {
    s, mem,
    push(bytes) { for (const b of bytes) { if (s.count >= 128) break; mem[s.wr] = b; s.wr = (s.wr + 1) % 128; s.count++; } s.stale = -1; },
    rxInfo: info,
    rxCount: () => info() & 0xff,
    /** xs_serial_read(buf) of serial-fixed-native.c: mode 1 = fixed length, 0 = IDF uart_ll_get_rxfifo_len */
    makeSerial(mode) {
      return {
        read(buf) {
          const cntNow = shown();
          const i = rxInfoDecode((cntNow & 0xff) | (s.rd << 8) | (s.wr << 19));
          const avail = (mode ? rxAvailFixed : rxAvailStock)(i.cnt, i.rd, i.wr);
          if (avail === 0) return undefined;
          const req = Math.min(buf.length, avail);
          const real = s.count > 0;
          for (let k = 0; k < req; k++) {
            buf[k] = mem[s.rd];
            if (s.count > 0 || advanceOnEmpty) s.rd = (s.rd + 1) % 128;
            if (s.count > 0) s.count--;
          }
          if (real) { s.stale = cntNow; s.polls = 0; }
          return req;
        },
      };
    },
  };
}

/** the loop serial-io.js runs: a stream of "ok\n" acks, polled once like an ISR callback and twice more like the 5 ms timer */
function run({ driver = "moddablefix", rxFix = 1, lagPolls = 0, acks = 59, advanceOnEmpty = false }) {
  const u = makeUart({ lagPolls, advanceOnEmpty });
  const serial = u.makeSerial(rxFix);
  const cap = makeRxCapture(256, 64), info = { limitHits: 0 };
  const gate = makeRxGate(driver, rxFix, u.rxInfo, u.rxCount);
  const got = [];
  const buf = new Uint8Array(64);
  const drain = () => drainRx(serial, { driver, getHwRxCount: gate, buf, deliver: (b, n) => { for (let i = 0; i < n; i++) got.push(b[i]); }, info, capture: cap, getRxInfo: u.rxInfo });
  for (let a = 0; a < acks; a++) {
    u.push([111, 107, 10]);
    drain();                                   // onReadable callback
    drain(); drain();                          // 5 ms polls in between
  }
  return { got, cap, info, u, text: String.fromCharCode(...got) };
}

function testSemantics() {
  assert.equal(rxAvailStock(0, 5, 5), 0);
  assert.equal(rxAvailStock(3, 5, 5), 128, "IDF: equal pointers and cnt > 0 = full");
  assert.equal(rxAvailFixed(3, 5, 5), 0, "fixed: a counter below 128 with equal pointers is empty");
  assert.equal(rxAvailFixed(128, 5, 5), 128);
  assert.equal(rxAvailFixed(0, 2, 7), 5); assert.equal(rxAvailStock(0, 2, 7), 5);
  assert.equal(rxAvailFixed(9, 120, 4), 12); assert.equal(rxAvailStock(9, 120, 4), 12);
  assert.deepEqual(rxInfoDecode(3 | (5 << 8) | (8 << 19)), { cnt: 3, rd: 5, wr: 8 });
  console.log("ok rx count semantics");
}

function testGoodHardware() {
  for (const rxFix of [0, 1]) {
    const r = run({ rxFix, lagPolls: 0 });
    assert.equal(r.got.length, 59 * 3, "rxfix=" + rxFix);
    assert.equal(r.text, "ok\n".repeat(59));
    assert.equal(r.cap.c.ghostBytes, 0);
  }
  console.log("ok credible rxfifo_cnt: both gates exact");
}

function testLaggingCounter() {
  // v84 behaviour (stock count + rxfifo_cnt gate): phantom bytes while the counter lags
  const bad = run({ rxFix: 0, lagPolls: 36 });
  assert.ok(bad.got.length > 59 * 3 * 5 && bad.got.length < 59 * 3 * 40, "phantom bytes expected, got " + bad.got.length);
  assert.ok(bad.cap.c.ghostBytes > 0 && bad.cap.c.ghostReads > 0 && bad.cap.c.stale > 0, JSON.stringify(bad.cap.c));
  assert.notEqual(bad.text, "ok\n".repeat(59));
  assert.ok(bad.text.startsWith("ok\n"));
  // v85 (pointer gate + fixed count): exact
  const good = run({ rxFix: 1, lagPolls: 36 });
  assert.equal(good.text, "ok\n".repeat(59));
  assert.equal(good.cap.c.ghostBytes, 0); assert.equal(good.cap.c.stale, 0);
  // the counter only refreshes on the next arrival
  const stuck = run({ rxFix: 1, lagPolls: Infinity });
  assert.equal(stuck.text, "ok\n".repeat(59));
  const stuckBad = run({ rxFix: 0, lagPolls: Infinity });
  assert.ok(stuckBad.info.limitHits > 0, "the stale counter keeps the stock loop reading until MAX_DRAIN");
    assert.ok(stuckBad.got.length <= 59 * 3 * (MAX_DRAIN + 64), "bounded: each of the 177 drain calls stops after MAX_DRAIN + one read");
  // the other possible hardware behaviour: an empty read moves the read pointer past the write pointer (pointers then differ)
  const adv = run({ rxFix: 0, lagPolls: 36, advanceOnEmpty: true });
  assert.ok(adv.got.length > 177);
  const advFixed = run({ rxFix: 1, lagPolls: 36, advanceOnEmpty: true });
  assert.equal(advFixed.text, "ok\n".repeat(59), "the fixed gate never starts an empty read, so the pointers never run ahead");
  console.log(`ok lagging rxfifo_cnt: stock loop returned ${bad.got.length} B for 177 (ghostBytes=${bad.cap.c.ghostBytes}), fixed exact`);
}

function testFullFifo() {
  for (const rxFix of [0, 1]) {
    const u = makeUart();
    u.push(Array.from({ length: 128 }, (_, i) => i));
    const serial = u.makeSerial(rxFix);
    const gate = makeRxGate("moddablefix", rxFix, u.rxInfo, u.rxCount);
    const got = [];
    drainRx(serial, { driver: "moddablefix", getHwRxCount: gate, buf: new Uint8Array(64), deliver: (b, n) => { for (let i = 0; i < n; i++) got.push(b[i]); } });
    assert.equal(got.length, 128, "rxfix=" + rxFix);
    assert.deepEqual(got, Array.from({ length: 128 }, (_, i) => i));
  }
  console.log("ok full 128-byte FIFO (equal pointers, cnt = 128) is read completely");
}

function testGateChoice() {
  const u = makeUart(); u.push([1, 2, 3]);
  let infoCalls = 0, cntCalls = 0;
  const info = () => { infoCalls++; return u.rxInfo(); }, cnt = () => { cntCalls++; return u.rxCount(); };
  // v87: the pointer gate is the default for both Moddable drivers; rxfix=0 is the explicit count-gate diagnostic
  assert.equal(makeRxGate("moddable", 1, info, cnt)(), 3); assert.equal(infoCalls, 1, "stock moddable rxfix=1 (default) uses the pointers");
  assert.equal(makeRxGate("moddable", 0, info, cnt)(), 3); assert.equal(cntCalls, 1, "stock moddable rxfix=0 keeps the rxfifo_cnt gate");
  assert.equal(makeRxGate("moddablefix", 1, info, cnt)(), 3); assert.equal(infoCalls, 2, "moddablefix rxfix=1 uses the pointers");
  assert.equal(makeRxGate("moddablefix", 0, info, cnt)(), 3); assert.equal(cntCalls, 2, "moddablefix rxfix=0 keeps the v84 gate");
  assert.equal(makeRxGate("idf", 1, info, cnt), cnt, "idf: no pointer gate (rx-drain reads always)");
  assert.equal(makeRxGate("moddablefix", 1, null, null), null);
  console.log("ok gate choice");
}

function testCapture() {
  const cap = makeRxCapture(8, 4);
  const buf = new Uint8Array(16);
  const w = (cnt, rd, wr) => cnt | (rd << 8) | (wr << 19);
  for (let i = 0; i < 6; i++) { buf.fill(0); buf[0] = 0x41 + i; buf[1] = 0x0a; cap.read(buf, 2, 3, w(2, 4, 6), w(0, 6, 6)); }
  assert.equal(cap.c.total, 12); assert.equal(cap.c.reads, 6);
  cap.read(buf, 3, 3, w(3, 6, 6), w(3, 9, 6));          // equal pointers, cnt 3: a ghost read
  assert.equal(cap.c.stale, 1); assert.equal(cap.c.ghostReads, 1); assert.equal(cap.c.ghostBytes, 3);
  cap.read(buf, 0, 3, w(0, 6, 6), w(0, 6, 6));
  assert.equal(cap.c.zero, 1);
  const s = cap.summary(48);
  assert.equal(s.mismatch, 1); assert.equal(s.maxOffset, -3); assert.equal(s.firstMismatch, 6);
  assert.equal(s.total, 15); assert.equal(s.head.length, 16);                 // 8 bytes captured
  assert.equal(s.headAscii, "A.B.C.D.");
  const lines = cap.lines("moddablefix rxfix=0", { hex: 64, reads: 4 });
  assert.ok(/^rx capture \[moddablefix rxfix=0\]: 15 B in 8 reads \(zero=1 stale=1 ghostReads=1 ghostBytes=3 maxRead=3 mismatch=1 maxOffset=-3 stranded=0\) first 8 B:$/.test(lines[0]), lines[0]);
  assert.ok(/^rx\[0000\] 410a420a430a440a \|A\.B\.C\.D\.\|$/.test(lines[1]), lines[1]);
  assert.ok(lines.some((l) => /^rx\[tail 7\.\.\] /.test(l)) === false, "tail line only when more than the 64 tail bytes were seen beyond the captured head");
  assert.ok(lines.some((l) => /^rx reads: #0 req3 cnt2>0 rw4\/6>6\/6 n2 \|/.test(l)), lines.join("\n"));
  assert.ok(lines.every((l) => l.length < 260));
  cap.reset();
  assert.equal(cap.c.total, 0); assert.equal(cap.dumped, false);
  // no hardware info (idf / host): counters that need pointers stay 0
  cap.read(buf, 2, 64, -1, -1);
  assert.equal(cap.c.ghostBytes, 0); assert.equal(cap.c.total, 2);
  // fixed size: a million bytes do not grow anything
  for (let i = 0; i < 20000; i++) cap.read(buf, 16, 16, -1, -1);
  assert.equal(cap.summary().head.length, 16);
  console.log("ok capture");
}

testSemantics(); testGoodHardware(); testLaggingCounter(); testFullFifo(); testGateChoice(); testCapture();
console.log("all rx-fifo tests passed");

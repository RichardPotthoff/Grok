// K2: simulated Klipper MCU over the binary protocol. Runs on Node and xst64.
//   node cutter-es6/esp32-stream/host/test-klipper-mcu-sim.js
import * as P from "../../es6/klipper-proto.js";
import { KlipperMcuSim } from "../../es6/klipper-mcu-sim.js";

const log = typeof print === "function" ? print : console.log;
const isNode = typeof process !== "undefined" && process.versions && process.versions.node;
let n = 0, fails = 0;
function ok(c, m) { if (c) n++; else { fails++; log("FAIL: " + m); } }
function eq(a, b, m) { ok(a === b, m + ": " + a + " != " + b); }

class Host {
  constructor(sim) {
    this.sim = sim || new KlipperMcuSim();
    this.dict = new P.DataDictionary();
    this.seq = new P.HostSequence();
    this.parser = new P.BlockParser();
    this.blocks = [];
    this.messages = [];
    this.acks = [];
  }
  receive(bytes) {
    this.blocks = []; this.messages = [];
    this.parser.push(bytes, 0, bytes.length, (b, o, l) => {
      const kind = this.seq.receive(b, o);
      this.acks.push(kind);
      const ms = this.dict.decodeBlock(b.subarray(o, o + l));
      for (let i = 0; i < ms.length; i++) this.messages.push(ms[i]);
    });
    return this.messages;
  }
  frame(name, args) {
    const b = new Uint8Array(64);
    const e = this.dict.encodeBlock(b, 0, this.seq.next(), name, ...args);
    return b.slice(0, e);
  }
  send(name, ...args) {
    return this.receive(this.sim.receive(this.frame(name, args)));
  }
  query(name, ...args) {
    const ms = this.send(name, ...args);
    if (!ms.length) throw new Error("No response to " + name);
    return ms[0].params;
  }
  identify() {
    this.dict = new P.DataDictionary();
    const r = new P.IdentifyReader();
    let guard = 0;
    while (!r.done && guard++ < 500) {
      const p = this.query("identify", r.offset, 40);
      r.add(p.offset, p.data);
    }
    this.dict = r.dictionary();
    return this.dict;
  }
  configure() {
    this.send("allocate_oids", 8);
    this.send("config_stepper", 0, 1, 2, 0, 2);
    this.send("config_stepper", 1, 3, 4, 0, 2);
    this.send("config_stepper", 2, 5, 6, 0, 2);
    this.send("config_endstop", 3, 7, 1);
    this.send("config_trsync", 4);
    this.send("finalize_config", 0xdeadbeef);
  }
}

{
  const h = new Host();
  const d = h.identify();
  eq(d.version, "cutter-es6-klipper-sim", "identify version");
  eq(d.constant("CLOCK_FREQ"), 16000000, "identify clock frequency");
  ok(!!d.lookup("queue_step"), "identify dictionary has queue_step");
  let c = h.query("get_config");
  eq(c.is_config, 0, "initially unconfigured");
  h.configure();
  c = h.query("get_config");
  eq(c.is_config, 1, "configured");
  eq(c.crc, 0xdeadbeef, "config crc");
  eq(c.is_shutdown, 0, "not shutdown");
  eq(c.move_count, 1024, "move count");

  const sim = h.sim;
  h.send("reset_step_clock", 0, 1000);
  h.send("set_next_step_dir", 0, 1);
  h.send("queue_step", 0, 100, 4, -10); // 1100, 1190, 1270, 1340
  h.send("set_next_step_dir", 0, 0);
  h.send("queue_step", 0, 60, 2, 0);    // 1400, 1460
  h.send("reset_step_clock", 1, 1000);
  h.send("set_next_step_dir", 1, 1);
  h.send("queue_step", 1, 50, 10, 0);

  eq(sim.twin.axes.x, 0, "no steps before advancing");
  sim.advanceTo(1099); eq(sim.position(0), 0, "before first step");
  sim.advanceTo(1100); eq(sim.position(0), 1, "first step");
  sim.advanceTo(1189); eq(sim.position(0), 1, "between steps");
  sim.advanceTo(1340); eq(sim.position(0), 4, "accelerated/decelerated move completes");
  eq(sim.twin.axes.y, 6, "y position at 1340");
  sim.advanceTo(1400); eq(sim.position(0), 3, "direction change applies to following move");
  sim.advance(100); eq(h.query("stepper_get_position", 0).pos, 2, "reported x position");
  eq(sim.twin.positions[1], 10, "twin oid position");
  eq(sim.twin.axes.z, 0, "z unchanged");
  eq(sim.usedMoves, 0, "completed moves released");
  eq(h.query("get_clock").clock, 1500, "get_clock");
  sim.advanceSeconds(0.001);
  eq(h.query("get_clock").clock, 17500, "advance seconds");
  eq(sim.twin.clock, 17500, "twin clock");

  // Multiple commands in one block, delivered byte by byte.
  const b = new Uint8Array(64);
  let p = P.beginBlock(b, 0, h.seq.next());
  p = h.dict.encode(b, p, "reset_step_clock", 2, 18000);
  p = h.dict.encode(b, p, "set_next_step_dir", 2, 1);
  p = h.dict.encode(b, p, "queue_step", 2, 10, 3, 5);
  p = P.finishBlock(b, 0, p);
  let received = 0;
  for (let i = 0; i < p; i++) {
    const r = sim.receive(b, i, i + 1);
    received += r.length;
    h.receive(r);
  }
  eq(received, 5, "fragmented block produces one ack");

  // Duplicate block must not execute twice.
  let nak = sim.receive(b.subarray(0, p));
  eq(nak.length, 5, "duplicate gets empty ack/nak");
  eq(P.blockSeq(nak), h.seq.sent & 15, "duplicate reports expected sequence");
  sim.advanceTo(19000);
  eq(sim.position(2), 3, "duplicate command not executed");

  // Corrupt block -> nak; retransmission succeeds.
  const f = h.frame("set_next_step_dir", [0, 1]);
  const bad = f.slice(); bad[bad.length - 2] ^= 1;
  let replies = sim.receive(bad);
  eq(h.seq.receive(replies), P.NAK, "corrupt block nak");
  replies = sim.receive(f);
  eq(h.seq.receive(replies), P.ACK, "retransmitted block ack");

  // Active stepper cannot reset its clock.
  h.send("reset_step_clock", 0, 19000);
  h.send("queue_step", 0, 100, 5, 0);
  const err = h.send("reset_step_clock", 0, 20000);
  ok(err.length && err[0].name === "sim_shutdown", "reset while active shuts down");
  eq(h.query("get_config").is_shutdown, 1, "config reports shutdown");
  eq(sim.usedMoves, 0, "shutdown clears moves");
  sim.advanceTo(30000);
  eq(sim.position(0), 2, "no movement after shutdown");
  sim.reset();
  eq(h.sim.clock, 0, "power reset clears clock");
}

{
  // Homing against a virtual endstop.
  const h = new Host(); h.identify(); h.configure();
  const sim = h.sim;
  sim.linkEndstop(3, 0, -8, -1);
  eq(h.query("endstop_query_state", 3).pin_value, 0, "endstop initially open");
  h.send("trsync_start", 4, 0, 0, 2);
  h.send("stepper_stop_on_trigger", 0, 4);
  h.send("endstop_home", 3, 100, 5, 2, 10, 1, 4, 1);
  h.send("reset_step_clock", 0, 100);
  h.send("set_next_step_dir", 0, 0);
  h.send("queue_step", 0, 20, 20, 0);
  h.send("queue_step", 0, 20, 20, 0);
  sim.advanceTo(200);
  let e = h.query("endstop_query_state", 3);
  eq(e.homing, 1, "homing in progress");
  sim.advanceTo(1000);
  // Steps at 120,140,...: 8th step at 260. Endstop checks every 10 from 100:
  // first match 260, second sample 265.
  eq(sim.position(0), -8, "homing stops at endstop");
  const out = h.receive(sim.takeOutput());
  e = h.query("endstop_query_state", 3);
  eq(e.homing, 0, "homing finished");
  eq(e.pin_value, 1, "endstop triggered");
  ok(out.length === 1 && out[0].name === "trsync_state" && out[0].params.trigger_reason === 1 &&
     out[0].params.clock === 265, "trigger reported at sampling time");
  eq(sim.usedMoves, 0, "homing clears remaining queue");

  h.send("queue_step", 0, 20, 3, 0);
  sim.advanceTo(1100);
  eq(sim.position(0), -8, "stopped stepper waits for clock reset");
  h.send("reset_step_clock", 0, 1100);
  h.send("set_next_step_dir", 0, 1);
  h.send("queue_step", 0, 20, 3, 0);
  sim.advanceTo(1200);
  eq(sim.position(0), -5, "stepper resumes after reset");

  // Manual endstop, disable homing, timeout.
  sim.setEndstop(3, 0);
  eq(h.query("endstop_query_state", 3).pin_value, 0, "manual endstop low");
  h.send("trsync_start", 4, 0, 0, 3);
  h.send("stepper_stop_on_trigger", 1, 4);
  h.send("endstop_home", 3, 1200, 5, 1, 10, 1, 4, 1);
  h.send("endstop_home", 3, 0, 0, 0, 0, 0, 0, 0);
  eq(h.query("endstop_query_state", 3).homing, 0, "sample_count 0 disables homing");
  h.send("trsync_set_timeout", 4, 1300);
  h.send("reset_step_clock", 1, 1200);
  h.send("set_next_step_dir", 1, 1);
  h.send("queue_step", 1, 50, 10, 0);
  sim.advanceTo(2000);
  eq(sim.position(1), 2, "trigger timeout stops stepper");
  const to = h.receive(sim.takeOutput());
  ok(to.length === 1 && to[0].params.trigger_reason === 3, "timeout reason");
}

{
  // 32-bit clock wrap and configuration errors.
  const sim = new KlipperMcuSim({ initialClock: 4294967296 - 100, clockFreq: 8000000 });
  const h = new Host(sim); h.identify(); h.configure();
  eq(h.query("get_clock").clock, 4294967296 - 100, "clock before wrap");
  h.send("reset_step_clock", 0, 4294967296 - 50);
  h.send("set_next_step_dir", 0, 1);
  h.send("queue_step", 0, 40, 3, 0);
  sim.advance(170);
  eq(sim.position(0), 3, "steps across clock wrap");
  const u = h.query("get_uptime");
  eq(u.high, 1, "uptime high"); eq(u.clock, 70, "uptime low");

  h.send("allocate_oids", 2);
  eq(h.query("get_config").is_shutdown, 1, "double allocation shuts down");

  const h2 = new Host(); h2.identify();
  h2.send("allocate_oids", 1);
  h2.send("config_stepper", 0, 1, 2, 0, 2);
  h2.send("queue_step", 0, 10, 1, 0);
  eq(h2.query("get_config").is_shutdown, 1, "queue before finalize shuts down");

  const h3 = new Host(new KlipperMcuSim({ moveCount: 2 })); h3.identify(); h3.configure();
  h3.send("reset_step_clock", 0, 0);
  h3.send("set_next_step_dir", 0, 1);
  for (let i = 0; i < 150; i++) {
    h3.send("queue_step", 0, 10, 1, 0);
    h3.sim.advance(10);
  }
  eq(h3.sim.position(0), 150, "long sequence with sequence wrap");
  h3.send("queue_step", 0, 1000, 1, 0);
  h3.send("queue_step", 0, 1000, 1, 0);
  h3.send("queue_step", 0, 1000, 1, 0);
  eq(h3.query("get_config").is_shutdown, 1, "move queue overflow shuts down");

  const h4 = new Host(); h4.identify();
  h4.send("emergency_stop");
  eq(h4.query("get_config").is_shutdown, 1, "emergency stop");
}

log((fails ? "FAIL" : "PASS") + " test-klipper-mcu-sim: " + n + " checks, " + fails + " failures" + (isNode ? " (Node)" : " (xst)"));
if (fails) throw new Error("test-klipper-mcu-sim failed");

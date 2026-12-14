#!/usr/bin/env node
/**
 * Printer simulator for esp32-stream, Node.js version of printer_sim.py. Needs Node.js only: no
 * npm packages (the serial port is set up with stty and read / written as a file).
 * The printer itself is ../../es6/printer-sim.js, the same code the app's 3D Print Sim runs, so a
 * G-code file behaves the same on the Pi and in the browser.
 *
 *   node printer_sim.mjs --port /dev/gcode-uart --baud 115200 --expect 2f230e05
 *   node printer_sim.mjs --stdio --speed 1000 --instant-temp < part.gcode     (replies on stdout)
 *   node printer_sim.mjs --port /dev/gcode-uart --baud 115200 --out job.gcode      (v107: also write a G-code file)
 *   node printer_sim.mjs --selftest
 *
 * Every line is answered like Marlin (see es6/printer-sim.js): "ok" once the line fits into the planner
 * buffer, held back while the buffer is full or M109 / M190 / M400 / G28 run. Moves take length / F
 * seconds, temperatures ramp (nozzle +3 / -1.5 °C/s, bed +1 / -0.5 °C/s from 22 °C).
 *
 *   --port P        serial device (default /dev/gcode-uart)         --baud N      (default 115200)
 *   --buffer N      planner moves (default 16)
 *   --speed X       simulated seconds per real second (default 1). NOTE: in printer_sim.py --speed was
 *                   a fixed mm/s; here the F word of the file sets the feed and --speed scales time.
 *   --instant-temp  heaters reach their target at once (no heating wait)
 *   --stats         progress line every 2 s     --quiet   only the final summary
 *   --idle S        end S seconds after the last line, when the printer is idle (default 5; 0 = never)
 *   --lines N       end after N lines           --expect H   exit 1 unless the fnv1a32 of all bytes is H
 *   --stdio         read G-code on stdin, write replies on stdout (stats on stderr), end at EOF
 *   --selftest      run built-in checks, no port needed
 *   --out FILE      v107: write every line the printer accepts to FILE as plain G-code, for OctoPrint / Klipper:
 *                   N<number> prefixes and *<checksum> suffixes are removed, blank lines and the host-protocol-only
 *                   lines M105 (temperature poll), M110 (line number reset), M114, M115, M155 are left out, and so are
 *                   lines the printer rejects (bad checksum / line number: the sender resends them). Comments are
 *                   dropped too unless --comments. The file is closed when the run ends (DONE, --idle, --lines, EOF,
 *                   Ctrl-C / SIGTERM); the path and the line count are printed at the end.
 *   --comments      with --out: keep ; comments (comment-only lines and trailing comments)
 * Needs the same Pi setup as printer_sim.py: the FTDI cable on /dev/gcode-uart (see README).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tty from "node:tty";
import { execFileSync } from "node:child_process";
import { PrinterSim, parseGcodeLine } from "../../es6/printer-sim.js";

const now = () => performance.now();

export function parseArgs(argv) {
  const o = { port: "/dev/gcode-uart", baud: 115200, buffer: 16, speed: 1, instantTemp: false, quiet: false,
    stats: false, idle: 5, lines: 0, expect: "", stdio: false, selftest: false, out: "", comments: false };
  const need = (i) => { if (i + 1 >= argv.length) throw new Error("missing value for " + argv[i]); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--port": o.port = need(i++); break;
      case "--baud": o.baud = Number(need(i++)); break;
      case "--buffer": o.buffer = Number(need(i++)); break;
      case "--speed": o.speed = Number(need(i++)); break;
      case "--idle": o.idle = Number(need(i++)); break;
      case "--lines": o.lines = Number(need(i++)); break;
      case "--expect": o.expect = need(i++).toLowerCase(); break;
      case "--instant-temp": o.instantTemp = true; break;
      case "--quiet": o.quiet = true; break;
      case "--stats": o.stats = true; break;
      case "--out": o.out = need(i++); break;
      case "--comments": o.comments = true; break;
      case "--stdio": o.stdio = true; break;
      case "--selftest": o.selftest = true; break;
      case "-h": case "--help": o.help = true; break;
      default: throw new Error("unknown option " + a);
    }
  }
  if (!(o.buffer >= 1) || !(o.speed > 0) || !(o.baud > 0)) throw new Error("--buffer, --speed and --baud must be positive");
  if (o.comments && !o.out) throw new Error("--comments needs --out FILE");
  return o;
}

/** Host-protocol-only commands: not part of a job file (polls and line-number bookkeeping of the sender). */
const PROTOCOL_ONLY = new Set(["M105", "M110", "M114", "M115", "M155"]);

/**
 * One received line as plain G-code: no N<number> prefix, no *<checksum>, no comment (unless keepComments).
 * Returns null for lines that are not part of a job file: blank, comment-only (unless keepComments), M105 / M110 /
 * M114 / M115 / M155.
 */
export function cleanGcodeLine(raw, keepComments = false) {
  let s = String(raw).replace(/\r$/, "");
  let comment = "";
  const sc = s.indexOf(";");
  if (sc >= 0) { comment = s.slice(sc).trimEnd(); s = s.slice(0, sc); }
  const star = s.lastIndexOf("*");
  if (star >= 0 && /^\s*\d+\s*$/.test(s.slice(star + 1))) s = s.slice(0, star);
  s = s.trim().replace(/^[Nn]\s*\d+\s*/, "").trim();
  if (s === "") return keepComments && comment ? comment : null;
  const m = /^([A-Za-z])\s*(\d+)/.exec(s);
  if (m && PROTOCOL_ONLY.has(m[1].toUpperCase() + Number(m[2]))) return null;
  return keepComments && comment ? s + " " + comment : s;
}

/** The --out file: accepted lines only (the same N / checksum rules as the printer), cleaned, written as they arrive. */
export class GcodeFile {
  constructor(path, { comments = false } = {}) {
    this.path = path;
    this.comments = comments;
    this.fd = fs.openSync(path, "w");
    this.lines = 0;        // lines written
    this.skipped = 0;      // blank / comment-only / protocol-only lines
    this.rejected = 0;     // bad checksum or line number (the sender resends these)
    this.last = 0;         // last accepted N
  }

  add(raw) {
    if (this.fd === null) return false;
    const p = parseGcodeLine(raw);
    if ((p.cs !== null && (p.n === null || p.cs !== p.csCalc)) || (p.n !== null && p.cmd !== "M110" && p.n !== this.last + 1)) {
      this.rejected++;
      return false;
    }
    if (p.n !== null) this.last = p.cmd === "M110" ? (p.w.N === undefined ? 0 : p.w.N) : p.n;
    const t = cleanGcodeLine(raw, this.comments);
    if (t === null) { this.skipped++; return false; }
    fs.writeSync(this.fd, t + "\n");
    this.lines++;
    return true;
  }

  close() {
    if (this.fd === null) return;
    fs.closeSync(this.fd);
    this.fd = null;
  }

  summary() {
    return "G-code file: " + this.path + ": " + this.lines + " lines"
      + (this.skipped || this.rejected ? " (left out: " + this.skipped + " blank / comment-only / host-protocol, " + this.rejected + " rejected)" : "");
  }
}

/**
 * Glue between a byte stream and the printer. io = { write(text), log(text) }.
 * Feed received text with push(); call tick() every few ms; done() is set when the run is over.
 */
export function createBridge(o, io) {
  const sim = new PrinterSim({
    bufferSize: o.buffer,
    instantTemp: o.instantTemp,
    onReply: (t) => io.write(t + "\n"),
  });
  const file = o.out ? new GcodeFile(o.out, { comments: o.comments }) : null;   // v107
  const q = [];          // complete lines the printer has not taken yet (its receive queue is full)
  let partial = "";
  let tLast = now();
  const tStart = tLast;
  let tFirst = null;
  let tRx = tLast;
  let tReport = tLast;
  let lastReported = -1;
  const b = { sim, file, done: false, reason: "" };

  const feed = () => { while (q.length && sim.feedLine(q[0])) { if (file) file.add(q[0]); q.shift(); } };
  const state = () => sim.getState();
  const progress = (final) => {
    const s = state();
    const el = ((tFirst === null ? now() : tRx) - (tFirst ?? now())) / 1000;
    const rate = el > 0 ? s.linesReceived / el : 0;
    return (final ? "DONE" : "progress") + ": lines=" + s.linesReceived + " bytes=" + s.bytes + " fnv1a32=" + s.fnv1a32
      + " elapsed=" + el.toFixed(1) + "s " + rate.toFixed(1) + " lines/s " + (el > 0 ? (s.bytes / el).toFixed(0) : 0) + " B/s"
      + " sim=" + s.simTime.toFixed(1) + "s (" + (s.simTime / 60).toFixed(1) + " min) T=" + s.nozzle.temp.toFixed(0) + "/" + s.nozzle.target
      + " B=" + s.bed.temp.toFixed(0) + "/" + s.bed.target + " buf=" + s.bufferUsed + "/" + s.bufferSize
      + " Z=" + s.pos.z.toFixed(3) + " moves=" + s.moveIndex;
  };

  b.push = (text) => {
    if (!text.length) return;
    const t = now();
    if (tFirst === null) tFirst = t;
    tRx = t;
    partial += text;
    let i;
    let from = 0;
    while ((i = partial.indexOf("\n", from)) >= 0) {
      let line = partial.slice(from, i);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      q.push(line);
      from = i + 1;
    }
    partial = partial.slice(from);
    feed();
    b.checkEnd();
  };

  b.tick = () => {
    const t = now();
    const dt = ((t - tLast) / 1000) * o.speed;
    tLast = t;
    sim.step(dt);
    feed();
    if (o.stats && !o.quiet && t - tReport >= 2000 && sim.linesReceived !== lastReported) {
      tReport = t; lastReported = sim.linesReceived;
      io.log(progress(false));
    }
    if (o.idle > 0 && tFirst !== null && !q.length && sim.isIdle() && t - tRx > o.idle * 1000) b.finish("idle");
    b.checkEnd();
  };

  b.checkEnd = () => { if (o.lines && sim.linesReceived >= o.lines && !b.done) b.finish("lines"); };

  /** Run everything that was received to the end as fast as possible (stdin at EOF). */
  b.drain = () => {
    for (let g = 0; g < 1e6 && (q.length || !sim.isIdle()); g++) {
      sim.runUntilIdle();
      const before = q.length;
      feed();
      if (q.length === before && sim.isIdle()) break;
    }
    if (partial) { q.push(partial); partial = ""; feed(); sim.runUntilIdle(); }
  };

  b.finish = (reason) => {
    if (b.done) return;
    b.done = true;
    b.reason = reason;
    b.summary = progress(true);
    if (file) file.close();
  };

  b.check = () => {
    if (!o.expect) return 0;
    const good = state().fnv1a32 === o.expect;
    io.log("checksum " + (good ? "MATCHES" : "DIFFERS from") + " expected " + o.expect);
    return good ? 0 : 1;
  };
  b.pendingText = () => partial.length;
  return b;
}

function openSerial(o) {
  // raw 8N1, no flow control, no echo, and no hangup on close (keeps modem lines quiet)
  execFileSync("stty", ["-F", o.port, String(o.baud), "raw", "-echo", "-echoe", "-echok", "-echoctl", "-echoke",
    "-crtscts", "-ixon", "-ixoff", "-hupcl", "clocal", "cread", "cs8", "-cstopb", "-parenb"]);
  const fd = fs.openSync(o.port, fs.constants.O_RDWR | fs.constants.O_NOCTTY);
  return {
    fd,
    // tty.ReadStream polls the fd; a plain fs read stream blocks a thread pool thread in read(2),
    // and that keeps the process from exiting at the end (Node 24)
    read: tty.isatty(fd) ? new tty.ReadStream(fd) : fs.createReadStream(null, { fd, autoClose: false, highWaterMark: 4096 }),
    write: (s) => { try { fs.writeSync(fd, s); } catch (e) { if (e.code !== "EAGAIN") throw e; } },
  };
}

async function selftest() {
  let pass = 0;
  let fail = 0;
  const ok = (c, m) => { if (c) pass++; else { fail++; console.error("FAIL: " + m); } };
  const out = [];
  const o = parseArgs(["--instant-temp", "--idle", "0", "--buffer", "4"]);
  const br = createBridge(o, { write: (t) => out.push(t), log: () => {} });
  const gcode = ["; start", "M104 S200", "M140 S60", "M190 S60", "M109 S200", "G28", "G92 E0", "G1 X10 Y0 F6000", "G1 X10 Y10 E1 F600"
    , "G1 X0 Y10 E2", "G1 X0 Y0 E3", "M400", "M105", "G1 X5 Y5 F6000", "", "M104 S0"];
  const text = gcode.join("\n") + "\n";
  // chunks split inside lines, CRLF on one of them
  const chunks = [text.slice(0, 7), text.slice(7, 30), text.slice(30, 31), text.slice(31).replace("M400\n", "M400\r\n")];
  for (const c of chunks) br.push(c);
  br.drain();
  const replies = out.join("").split("\n").filter(Boolean);
  ok(replies.length === gcode.length, "one reply per line: " + replies.length + " of " + gcode.length);
  ok(replies.filter((r) => r === "ok").length === gcode.length - 1, "all plain ok but one");
  ok(replies.some((r) => /^ok T:200\.0 \/200\.0 B:60\.0 \/60\.0$/.test(r)), "M105 reply " + replies.find((r) => r.startsWith("ok T")));
  const s = br.sim.getState();
  let h = 0x811c9dc5;
  for (const c of new TextEncoder().encode(text.replace("M400\r\n", "M400\n"))) h = Math.imul(h ^ c, 0x01000193) >>> 0;
  ok(s.fnv1a32 === h.toString(16).padStart(8, "0"), "fnv1a32 " + s.fnv1a32);
  ok(s.moveIndex === 5 && s.idle, "5 moves done, idle");
  ok(Math.abs(s.extrudedMm - 3) < 1e-9, "extruded 3 mm");
  ok(s.simTime > 2.5 && s.simTime < 3.5, "sim time of 3 x 10 mm at 10 mm/s + travel: " + s.simTime.toFixed(2));
  // v107: --out FILE
  {
    ok(cleanGcodeLine("N12 G1 X1 Y2 E3 *57") === "G1 X1 Y2 E3", "N and checksum stripped");
    ok(cleanGcodeLine("G1 X1 ; go") === "G1 X1" && cleanGcodeLine("G1 X1 ; go", true) === "G1 X1 ; go", "comments optional");
    ok(cleanGcodeLine("; only") === null && cleanGcodeLine("; only", true) === "; only" && cleanGcodeLine("  ") === null, "comment-only / blank lines");
    ok(cleanGcodeLine("M105") === null && cleanGcodeLine("N3 M110 N0*125") === null && cleanGcodeLine("M104 S200") === "M104 S200", "M105 / M110 left out, M104 kept");
    const tmp = path.join(os.tmpdir(), "printer_sim_selftest_" + process.pid + ".gcode");
    const cs = (t) => { let c = 0; for (let i = 0; i < t.length; i++) c ^= t.charCodeAt(i); return c; };
    const numbered = (n, t) => { const x = "N" + n + " " + t; return x + "*" + cs(x); };
    const input = ["; job", "M110 N0", numbered(1, "G28"), numbered(2, "G1 X10 F6000 ; fast"), "N3 G1 X11*1", numbered(3, "G1 X12"), "M105", "G1 X13", "", "M104 S0"];
    const oo = parseArgs(["--instant-temp", "--idle", "0", "--out", tmp]);
    const b2 = createBridge(oo, { write: () => {}, log: () => {} });
    b2.push(input.join("\n") + "\n");
    b2.drain();
    b2.finish("test");
    const got = fs.readFileSync(tmp, "utf8");
    ok(got === "G28\nG1 X10 F6000\nG1 X12\nG1 X13\nM104 S0\n", "file: clean lines, the bad checksum line left out: " + JSON.stringify(got));
    ok(b2.file.lines === 5 && b2.file.rejected === 1 && b2.file.skipped === 4 && b2.file.fd === null, "counts, closed at the end: " + b2.file.summary());
    fs.unlinkSync(tmp);
  }
  console.log("selftest: " + pass + " passed, " + fail + " failed");
  return fail ? 1 : 0;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) { console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^#!.*\n/, "")); return 0; }
  if (o.selftest) return selftest();
  const log = (s) => { if (o.stdio) process.stderr.write(s + "\n"); else console.log(s); };
  let io;
  let port = null;
  if (o.stdio) io = { write: (t) => process.stdout.write(t), log };
  else {
    port = openSerial(o);
    io = { write: port.write, log };
  }
  const br = createBridge(o, io);
  if (!o.quiet) log("printer_sim.mjs: " + (o.stdio ? "stdio" : o.port + " " + o.baud) + ", buffer " + o.buffer + ", speed x" + o.speed
    + (o.instantTemp ? ", instant temperatures" : "") + (o.out ? ", G-code to " + o.out + (o.comments ? " (with comments)" : "") : ""));
  const timer = setInterval(br.tick, 5);
  const source = o.stdio ? process.stdin : port.read;
  if (o.stdio) process.stdin.setEncoding("utf8");
  let eof = false;
  source.on("data", (d) => br.push(typeof d === "string" ? d : d.toString("latin1")));
  source.on("end", () => { eof = true; });
  source.on("error", (e) => { if (!o.quiet) log("note: " + e.message); eof = true; });
  const onSignal = () => br.finish("signal");
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  await new Promise((resolve) => {
    const poll = setInterval(() => {
      if (eof && !br.done) { if (o.stdio) br.drain(); br.finish("eof"); }
      if (br.done) { clearInterval(poll); resolve(); }
    }, 10);
  });
  clearInterval(timer);
  if (br.pendingText() && !o.quiet) log("note: " + br.pendingText() + " bytes after the last newline (not counted)");
  log(br.summary);
  if (br.file) log(br.file.summary());
  const code = br.check();
  await new Promise((r) => { setTimeout(r, 300); process.stdout.write("", r); }); // let piped output drain
  return code;
}

if (import.meta.url === new URL("file://" + process.argv[1]).href || process.argv[1]?.endsWith("printer_sim.mjs")) {
  main().then((c) => process.exit(c), (e) => { console.error("printer_sim.mjs: " + e.message); process.exit(2); });
}

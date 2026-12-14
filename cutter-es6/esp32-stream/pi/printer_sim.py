#!/usr/bin/env python3
"""Printer simulator for esp32-stream: reads G-code from a serial port, answers like Marlin.

Every received line (including comments and empty lines: this simulator answers ALL lines, a real Marlin
does not answer lines that are empty after stripping comments) is
  * appended byte for byte to --out (default received.gcode),
  * hashed (FNV-1a 32 over all bytes, the same checksum esp32-bench / esp32-stream print),
  * queued into a planner buffer of --buffer moves (default 4, like Marlin's BLOCK_BUFFER_SIZE is larger,
    but the host side keeps N lines in flight); "ok\\n" is sent as soon as the line fits into the buffer.
A G0/G1 move takes length / speed seconds of simulated execution (speed = --speed mm/s, default 25;
--speed 0 uses the F word of the file). --fast answers "ok" at once (throughput test of the ESP32).
The run ends after --idle seconds without data (default 5) or when --lines lines arrived; then the
summary is printed (lines, bytes, fnv1a32, rate) and compared with --expect if given.

  python3 printer_sim.py --port /dev/gcode-uart --baud 115200 --speed 25
  python3 printer_sim.py --port /dev/gcode-uart --fast --expect 2f230e05
  python3 printer_sim.py --port /dev/gcode-uart --out job.gcode --clean       (v107: plain G-code for OctoPrint / Klipper)
--clean (with --out): write the file as plain G-code instead of byte for byte: N<number> prefixes and *<checksum>
suffixes removed, blank lines, comments (unless --comments) and the host-protocol-only lines M105 / M110 / M114 /
M115 / M155 left out. The checksum above (--expect) is still over the bytes received. This script does not check
N / checksums (printer_sim.mjs does, and leaves rejected lines out of its file).
Needs pyserial (in the ESP-IDF Python env, or: pip install pyserial / apt install python3-serial).
"""
import argparse, math, re, sys, time
from collections import deque

try:
    import serial
except ImportError:
    sys.exit("printer_sim.py needs pyserial: pip install pyserial (or apt install python3-serial)")

WORD = re.compile(rb"([XYZEF])(-?\d+(?:\.\d*)?)")
PROTOCOL_ONLY = {"M105", "M110", "M114", "M115", "M155"}


def clean_gcode_line(raw, keep_comments=False):
    """v107: one received line as plain G-code (same rules as cleanGcodeLine in printer_sim.mjs), or None."""
    s = raw.decode("latin-1").rstrip("\r\n")
    comment = ""
    sc = s.find(";")
    if sc >= 0:
        comment, s = s[sc:].rstrip(), s[:sc]
    star = s.rfind("*")
    if star >= 0 and re.fullmatch(r"\s*\d+\s*", s[star + 1:]):
        s = s[:star]
    s = re.sub(r"^[Nn]\s*\d+\s*", "", s.strip()).strip()
    if s == "":
        return comment if keep_comments and comment else None
    m = re.match(r"([A-Za-z])\s*(\d+)", s)
    if m and m.group(1).upper() + str(int(m.group(2))) in PROTOCOL_ONLY:
        return None
    return s + " " + comment if keep_comments and comment else s


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--port", default="/dev/gcode-uart")
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--buffer", type=int, default=4, help="planner moves buffered before ok is held back")
    ap.add_argument("--speed", type=float, default=25.0, help="mm/s for every move; 0 = use F from the file")
    ap.add_argument("--fast", action="store_true", help="reply ok immediately, no simulated motion")
    ap.add_argument("--no-ok", action="store_true", help="never reply (free-running mode needs no ok)")
    ap.add_argument("--drop-ack-at", type=int, action="append", default=[], metavar="N",
                    help="do not reply ok to line number N (1-based; repeat for several): tests the ESP32 missing-ack timeout, e.g. --drop-ack-at 35086")
    ap.add_argument("--out", default="received.gcode")
    ap.add_argument("--clean", action="store_true", help="--out as plain G-code (no N / checksum, no blank, comment or host-protocol lines)")
    ap.add_argument("--comments", action="store_true", help="with --clean: keep ; comments")
    ap.add_argument("--idle", type=float, default=5.0, help="seconds without data that end the run")
    ap.add_argument("--lines", type=int, default=0, help="end after this many lines (0 = idle timeout)")
    ap.add_argument("--expect", default="", help="expected fnv1a32 (e.g. 2f230e05 on the ESP32)")
    ap.add_argument("--progress", type=float, default=2.0, help="seconds between progress lines")
    a = ap.parse_args()

    ser = serial.Serial(a.port, a.baud, timeout=0.05)
    ser.reset_input_buffer()
    out = open(a.out, "wb")
    h, nbytes, nlines, nout = 0x811C9DC5, 0, 0, 0
    pos = {b"X": 0.0, b"Y": 0.0, b"Z": 0.0, b"E": 0.0}
    feed = 1500.0          # mm/min, modal
    sim_time = 0.0         # seconds of simulated motion
    planner = deque()      # finish times (time.monotonic) of buffered moves
    t_first = t_last = None
    t_report = time.monotonic()
    pending = b""
    last_reported = -1

    def move_seconds(line):
        nonlocal feed
        s = line.lstrip()
        if not (s.startswith(b"G1") or s.startswith(b"G0")):
            return 0.0
        code = s.split(b";", 1)[0]
        d2, de = 0.0, 0.0
        for k, v in WORD.findall(code):
            v = float(v)
            if k == b"F":
                feed = v
            else:
                if k == b"E":
                    de = v - pos[k]
                else:
                    d2 += (v - pos[k]) ** 2
                pos[k] = v
        dist = math.sqrt(d2) or abs(de)
        v = a.speed if a.speed > 0 else feed / 60.0
        return dist / v if v > 0 else 0.0

    def report(final=False):
        el = (t_last - t_first) if t_first else 0.0
        rate = nlines / el if el > 0 else 0.0
        msg = (f"{'DONE' if final else 'progress'}: lines={nlines} bytes={nbytes} fnv1a32={h:08x} "
               f"elapsed={el:.1f}s {rate:.1f} lines/s {nbytes / el if el > 0 else 0:.0f} B/s "
               f"sim_motion={sim_time:.1f}s ({sim_time / 60:.1f} min) Z={pos[b'Z']:.3f}")
        print(msg, flush=True)

    try:
        while True:
            try:
                data = ser.read(max(1, ser.in_waiting))   # returns as soon as a byte is there (timeout 0.05 s)
            except serial.SerialException as e:   # the other end went away (e.g. pty closed)
                print(f"note: {e}")
                break
            now = time.monotonic()
            if data:
                if t_first is None:
                    t_first = now
                t_last = now
                pending += data
                while True:
                    i = pending.find(b"\n")
                    if i < 0:
                        break
                    line, pending = pending[: i + 1], pending[i + 1:]
                    if a.clean:
                        t = clean_gcode_line(line, a.comments)
                        if t is not None:
                            out.write(t.encode("latin-1") + b"\n")
                            out.flush()
                            nout += 1
                    else:
                        out.write(line)
                    for b in line:
                        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
                    nbytes += len(line)
                    nlines += 1
                    dur = 0.0 if a.fast else move_seconds(line)
                    sim_time += dur
                    if not a.fast and dur > 0:
                        while planner and planner[0] <= time.monotonic():
                            planner.popleft()
                        if len(planner) >= a.buffer:       # buffer full: hold the ok until the head finishes
                            wait = planner[0] - time.monotonic()
                            if wait > 0:
                                time.sleep(wait)
                            planner.popleft()
                        start = max(time.monotonic(), planner[-1] if planner else 0.0)
                        planner.append(start + dur)
                    if not a.no_ok and nlines not in a.drop_ack_at:
                        ser.write(b"ok\n")
                    if a.lines and nlines >= a.lines:
                        raise StopIteration
            elif t_last is not None and now - t_last > a.idle:
                break
            if t_first is not None and now - t_report >= a.progress and nlines != last_reported:
                t_report, last_reported = now, nlines
                report()
    except (StopIteration, KeyboardInterrupt):
        pass
    except serial.SerialException as e:   # write failed: the other end went away
        print(f"note: {e}")
    out.close()
    if pending:
        print(f"note: {len(pending)} bytes after the last newline (not counted)")
    report(final=True)
    print(f"G-code file: {a.out}: {nout if a.clean else nlines} lines" + (" (clean)" if a.clean else " (raw)"))
    if a.expect:
        ok = f"{h:08x}" == a.expect.lower()
        print(f"checksum {'MATCHES' if ok else 'DIFFERS from'} expected {a.expect}")
        sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()

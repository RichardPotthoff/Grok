#!/usr/bin/env python3
"""ESP32 console logger: optional reset via RTS, timestamps, repeated lines collapsed, stop on a marker.

  python3 esp32log.py                                # /dev/esp32-console, 115200, reset, until "stream done"
  python3 esp32log.py --no-reset --log run.txt
  python3 esp32log.py --done "esp32-bench: done"     # for the esp32-bench app
Reset: DTR released (GPIO0 high = normal boot), RTS pulsed (EN low), as esptool does.
Identical consecutive lines (e.g. the instrumented build's once-a-second "instruments" lines after the app has
finished, which can arrive as a backlog) are printed once, then "... repeated N times".
Needs pyserial (ESP-IDF Python env, or pip install pyserial / apt install python3-serial).
"""
import argparse, re, sys, time

try:
    import serial
except ImportError:
    sys.exit("esp32log.py needs pyserial: pip install pyserial (or apt install python3-serial)")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--port", default="/dev/esp32-console")
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--no-reset", action="store_true", help="do not pulse RTS (attach to a running board)")
    ap.add_argument("--done", default=r"stream (done|stopped)|esp32-bench: done",
                    help="regex; stop --after seconds after a matching line ('' = never)")
    ap.add_argument("--after", type=float, default=2.0)
    ap.add_argument("--timeout", type=float, default=0, help="stop after this many seconds (0 = no limit)")
    ap.add_argument("--log", default="", help="also append the output to this file")
    ap.add_argument("--wall", action="store_true", help="wall-clock time instead of seconds since start")
    a = ap.parse_args()

    ser = serial.Serial()
    ser.port, ser.baudrate, ser.timeout = a.port, a.baud, 0.1
    ser.dtr = False          # set before open: no glitch into download mode
    ser.rts = False
    ser.open()
    if not a.no_reset:
        ser.dtr = False
        ser.rts = True       # EN low
        time.sleep(0.15)
        ser.rts = False      # EN high: boot
        ser.reset_input_buffer()
    t0 = time.monotonic()
    logf = open(a.log, "a") if a.log else None
    done_re = re.compile(a.done) if a.done else None
    prev, reps, stop_at, buf = None, 0, None, b""

    def emit(text):
        stamp = time.strftime("%H:%M:%S") if a.wall else f"{time.monotonic() - t0:9.3f}"
        s = f"[{stamp}] {text}"
        print(s, flush=True)
        if logf:
            logf.write(s + "\n"); logf.flush()

    def flush_reps():
        nonlocal reps
        if reps:
            emit(f"... repeated {reps} times")
            reps = 0

    try:
        while True:
            data = ser.read(4096)
            now = time.monotonic()
            if data:
                buf += data
                while b"\n" in buf:
                    raw, buf = buf.split(b"\n", 1)
                    line = raw.rstrip(b"\r").decode("utf-8", "replace")
                    if line == prev:
                        reps += 1
                        continue
                    flush_reps()
                    prev = line
                    emit(line)
                    if done_re and stop_at is None and done_re.search(line):
                        stop_at = now + a.after
            if stop_at is not None and now >= stop_at:
                break
            if a.timeout and now - t0 > a.timeout:
                emit("(timeout)")
                break
    except KeyboardInterrupt:
        pass
    flush_reps()
    ser.close()


if __name__ == "__main__":
    main()

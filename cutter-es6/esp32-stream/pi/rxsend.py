#!/usr/bin/env python3
"""Send a known pattern to the ESP32's UART2 for the /rxtest diagnostic (esp32-stream v85).

  pattern lines:  R000\\n R001\\n ... R999\\n R000\\n ...   (5 bytes each, the number counts up, mod 1000)
  pattern ok:     ok\\n ok\\n ...                          (3 bytes each: what printer_sim answers)

The ESP side (GET /rxtest?driver=moddablefix&n=200&pattern=lines&boot=<bootId>) counts what arrives and says
whether bytes are phantom, missing or out of sequence. Start this script right after the /rxtest request
(--delay 1 waits one second so the ESP has opened the port).

  python3 pi/rxsend.py --port /dev/gcode-uart --baud 115200 --n 200 --pattern lines --delay 1
  python3 pi/rxsend.py --n 200 --pattern ok --gap-ms 20          # one "ok" every 20 ms, like a printer acking moves
  python3 pi/rxsend.py --n 1000 --burst 20                       # 20 tokens per write (a 100-byte burst)
Needs pyserial.
"""
import argparse, sys, time

try:
    import serial
except ImportError:
    sys.exit("rxsend.py needs pyserial: pip install pyserial (or apt install python3-serial)")


def token(pattern, i):
    if pattern == "ok":
        return b"ok\n"
    return b"R%03d\n" % (i % 1000)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--port", default="/dev/gcode-uart")
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--n", type=int, default=200, help="number of tokens")
    ap.add_argument("--pattern", choices=["lines", "ok"], default="lines")
    ap.add_argument("--gap-ms", type=float, default=0.0, help="pause after each write (0 = back to back)")
    ap.add_argument("--burst", type=int, default=1, help="tokens per write")
    ap.add_argument("--delay", type=float, default=1.0, help="seconds to wait before sending")
    a = ap.parse_args()

    ser = serial.Serial(a.port, a.baud, timeout=0.05)
    ser.reset_input_buffer()
    time.sleep(a.delay)
    sent = 0
    t0 = time.monotonic()
    i = 0
    while i < a.n:
        k = min(a.burst, a.n - i)
        data = b"".join(token(a.pattern, j) for j in range(i, i + k))
        ser.write(data)
        sent += len(data)
        i += k
        if a.gap_ms > 0:
            ser.flush()
            time.sleep(a.gap_ms / 1000.0)
    ser.flush()
    el = time.monotonic() - t0
    print(f"sent {a.n} x {a.pattern} = {sent} bytes in {el:.2f} s on {a.port} at {a.baud} baud", flush=True)
    # anything the ESP sent back meanwhile (nothing, unless it is streaming) is ignored
    ser.close()


if __name__ == "__main__":
    main()

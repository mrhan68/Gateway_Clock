#!/home/chien/.espressif/python_env/idf5.3_py3.11_env/bin/python
"""Read the gateway's serial console and optionally send ONE allow-listed command.

Usage: scripts/board/serial_cmd.py <seconds> [command words...]
  - Opens /dev/ttyACM0 at 115200 with default DTR/RTS (setting them False resets the board).
  - Only read-only / test commands in ALLOWED are sent; anything else is refused.
  - Secrets are masked before printing: claim PIN, passwords, API keys.
  - Output is printed and appended to testing/manual/logs/serial.log.
"""
import os
import re
import sys
import time

import serial

PORT = "/dev/ttyACM0"
ALLOWED = (
    "status", "help", "ble status", "ble reg ", "ble test ", "rule list",
    "relay status", "reboot", "wifi status", "mqtt status", "sd status",
    "schedule list", "sd cat /sdcard/logs/crash.log",
)
FORBIDDEN = ("factory", "wifi reset", "config show", "config set", "erase", "format")
SECRET = re.compile(r"(?i)(pin|pass(word)?|api[_ -]?key|token|secret)(\s*[:=]\s*)(\S+)")
LOG = os.path.join(os.path.dirname(__file__), "..", "..", "testing", "manual", "logs", "serial.log")


def mask(line: str) -> str:
    return SECRET.sub(lambda m: m.group(1) + m.group(3) + "***", line)


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    secs = float(sys.argv[1])
    cmd = " ".join(sys.argv[2:]).strip()
    if cmd:
        low = cmd.lower()
        if any(f in low for f in FORBIDDEN) or not any(low == a.strip() or low.startswith(a) for a in ALLOWED):
            print(f"REFUSED: '{cmd}' is not an allow-listed command")
            return 3
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    deadline = time.time() + secs
    with open(LOG, "a", encoding="utf-8") as log:
        log.write(f"\n==== {time.strftime('%Y-%m-%d %H:%M:%S')} cmd={cmd!r} secs={secs}\n")
        ser = None
        sent = False
        buf = b""
        while time.time() < deadline:
            if ser is None:
                try:
                    ser = serial.Serial(PORT, 115200, timeout=0.2)
                except serial.SerialException:
                    time.sleep(0.5)  # port vanishes while the board re-enumerates after a reset
                    continue
                if cmd and not sent:
                    time.sleep(0.3)
                    ser.write((cmd + "\r\n").encode())
                    sent = True
            try:
                chunk = ser.read(4096)
            except serial.SerialException:
                ser.close()
                ser = None
                continue
            buf += chunk
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                line = mask(raw.decode("utf-8", "replace").rstrip("\r"))
                print(line, flush=True)
                log.write(line + "\n")
        if ser:
            ser.close()
        if cmd and not sent:
            print(f"ERROR: could not open {PORT} (exists={os.path.exists(PORT)}, /dev entries={len(os.listdir('/dev'))}); command not sent")
            return 4
    return 0


if __name__ == "__main__":
    sys.exit(main())

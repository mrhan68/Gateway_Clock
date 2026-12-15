#!/usr/bin/env python3
"""Sandbox-side client: send one CLI command to the serial bridge, print the reply.

  python3 scripts/serial-bridge/ask.py "status"
  python3 scripts/serial-bridge/ask.py --tail 40      # last lines of serial.log
"""
import argparse
import os
import sys
import time
import uuid
from pathlib import Path

BASE = Path(__file__).resolve().parents[2] / ".serial-bridge"   # requests (writable)
OUT = Path.home() / ".serial-bridge-out"                          # responses + log (read-only from the sandbox)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", nargs="?")
    ap.add_argument("--timeout", type=float, default=15)
    ap.add_argument("--tail", type=int)
    a = ap.parse_args()

    if a.tail:
        log = OUT / "serial.log"
        if not log.exists():
            sys.exit("no serial.log yet: is the bridge running?")
        print("\n".join(log.read_text(encoding="utf-8", errors="replace").splitlines()[-a.tail:]))
        return
    if not a.cmd:
        ap.error("cmd required")

    (BASE / "requests").mkdir(parents=True, exist_ok=True)
    rid = uuid.uuid4().hex[:12]
    tmp = BASE / "requests" / f"{rid}.tmp"
    tmp.write_text(a.cmd + "\n", encoding="utf-8")
    os.replace(tmp, BASE / "requests" / f"{rid}.cmd")

    out = OUT / "responses" / f"{rid}.out"
    deadline = time.time() + a.timeout
    while time.time() < deadline:
        if out.exists():
            print(out.read_text(encoding="utf-8"))
            return  # the bridge expires responses; the sandbox cannot delete them
        time.sleep(0.2)
    (BASE / "requests" / f"{rid}.cmd").unlink(missing_ok=True)
    sys.exit(f"timeout after {a.timeout}s: bridge not running? (start scripts/serial-bridge/bridge.py outside the sandbox)")


if __name__ == "__main__":
    main()

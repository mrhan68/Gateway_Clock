#!/usr/bin/env python3
"""Manual-tier test: touch module on GPIO 4 dismisses a ringing alarm within 500 ms.

FSD: GPIO 4 / BTN_SCREEN_NEXT, "Khi chuông reo: Chạm nhanh = TẮT CHUÔNG NGAY (<500ms)".

Runs from the sandbox through the serial bridge:
  1. sends `schedule test` -> the buzzer rings (log: "ALARM TRIGGERED")
  2. the operator touches the TTP223 once
  3. reads serial.log for "Button 2 pressed during alarm" and "Alarm stopped"
     and measures the firmware latency between the two log timestamps

Limit: the log timestamps start after the ISR, so two delays are not seen in the
log: the TTP223's ~60 ms detection and display.c's 25 ms level re-check. Both
are added as constants to the budget check.

If nothing is touched within --wait seconds, it sends `alarm dismiss` and FAILS.
"""
import argparse
import re
import subprocess
import sys
import time
from pathlib import Path

LOG = Path.home() / ".serial-bridge-out" / "serial.log"
ASK = Path(__file__).with_name("ask.py")
TTP223_DETECT_MS = 60
RECHECK_MS = 25
BUDGET_MS = 500
TS = r"^I \((\d+)\) DISPLAY: "


def ask(cmd):
    return subprocess.run([sys.executable, str(ASK), cmd], capture_output=True, text=True, timeout=30).stdout


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wait", type=int, default=60, help="seconds to wait for the touch")
    a = ap.parse_args()

    start = LOG.stat().st_size
    out = ask("schedule test")
    if "Triggering test alarm" not in out:
        print("FAIL: alarm not triggered\n" + out)
        return 1
    print("Alarm is ringing: touch the module ONCE now.", flush=True)

    deadline = time.time() + a.wait
    trig = press = stop = None
    while time.time() < deadline and stop is None:
        time.sleep(0.5)
        new = LOG.read_text(encoding="utf-8", errors="replace")[start:] if LOG.stat().st_size > start else ""
        for line in new.splitlines():
            if trig is None and (m := re.search(TS + r"ALARM TRIGGERED", line)):
                trig = int(m[1])
            elif press is None and (m := re.search(TS + r"Button 2 pressed during alarm", line)):
                press = int(m[1])
            elif press is not None and stop is None and (m := re.search(TS + r"Alarm stopped", line)):
                stop = int(m[1])

    if stop is None:
        ask("alarm dismiss")
        print(f"FAIL: no touch-dismiss within {a.wait}s (alarm stopped via CLI). trig={trig} press={press}")
        return 1
    fw_ms = stop - press
    total = fw_ms + TTP223_DETECT_MS + RECHECK_MS
    verdict = "PASS" if total <= BUDGET_MS else "FAIL"
    print(f"{verdict}: ring at {trig} ms, touch handled at {press} ms, buzzer off at {stop} ms")
    print(f"  firmware latency {fw_ms} ms + TTP223 ~{TTP223_DETECT_MS} ms + re-check {RECHECK_MS} ms = {total} ms (budget {BUDGET_MS} ms)")
    return 0 if verdict == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Serial bridge: lets a sandboxed AI agent use the board's serial CLI.

Run it OUTSIDE the sandbox (in your own terminal). It is the only process that
touches the serial port. The sandboxed agent talks to it through files in
files:

  <repo>/.serial-bridge/requests/<id>.cmd   the agent writes one CLI command
  ~/.serial-bridge-out/responses/<id>.out   the bridge writes the output
  ~/.serial-bridge-out/serial.log           everything the board prints

The output directory is outside the repo on purpose: the sandbox can READ it
but not WRITE it, so no sandboxed agent can forge a response or the log (which
may be used as test evidence). Responses are deleted after RESPONSE_TTL_S.

Safety, enforced HERE (the trusted side), not by the agent:
  * only commands in ALLOWED (read-only) are sent; everything else is
    rejected and written to the response file as "REJECTED"
  * values that look like secrets (PIN, password, API key, token) are masked
    in both the responses and serial.log
  * the port is opened with default DTR/RTS, because forcing them low resets
    the board

Usage:
  ~/.espressif/python_env/idf5.3_py3.11_env/bin/python scripts/serial-bridge/bridge.py [--port /dev/ttyACM0]
"""
import argparse
import os
import re
import sys
import threading
import time
from pathlib import Path

try:
    import serial  # pyserial
except ImportError:
    serial = None

# Read-only CLI commands only. Anything that writes config, resets, reboots,
# drives relays or wipes storage is deliberately absent.
ALLOWED = {
    "help", "status", "time",
    "wifi status", "mqtt status", "ble status", "relay status",
    "rule list", "schedule list",
    "sd status", "sd queue", "sd diag",
    # Alarm test (FSD GPIO 4 dismiss check): rings the buzzer, writes no
    # config. "alarm dismiss" is the fallback stop if the touch fails.
    "schedule test", "alarm dismiss",
    # GOAL-018 A2/A3 (operator-approved 2026-12-15): exact fake-sensor
    # registration and a reboot. No other `ble reg` argument is accepted.
    "ble reg fake-sens-01 AA:BB:CC:DD:EE:01", "reboot",
}
# NOT allowed on purpose: "config show" prints the claim PIN, Wi-Fi/SoftAP
# passwords and the API key. Regex masking is only a second layer, so the
# command itself stays out.

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
BOX_RE = re.compile(r"[─-╿▀-▟]")
SECRET_RE = re.compile(
    r"(?i)((?:claim[ _-]?pin|pin|pass(?:word)?|psk|api[ _-]?key|apikey|secret|token)"
    r"[\"']?\s*[:=]\s*[\"']?)([^\s\"',|}]+)"
)
ALIVE_RE = re.compile(r"\[SYS\] Alive")
RESPONSE_TTL_S = 120


def clean(text: str) -> str:
    text = ANSI_RE.sub("", text)
    text = BOX_RE.sub("", text)
    text = SECRET_RE.sub(lambda m: m.group(1) + "****", text)
    lines = [ln.rstrip() for ln in text.splitlines()]
    return "\n".join(ln for ln in lines if ln.strip() and not ALIVE_RE.search(ln))


class Bridge:
    def __init__(self, port, req_dir: Path, out_dir: Path, collect_s: float, fake: bool):
        self.req = req_dir / "requests"
        self.resp = out_dir / "responses"
        self.req.mkdir(parents=True, exist_ok=True)
        self.resp.mkdir(parents=True, exist_ok=True)
        self.log = open(out_dir / "serial.log", "a", encoding="utf-8")
        self.collect_s = collect_s
        self.buf = []
        self.lock = threading.Lock()
        self.fake = fake
        if fake:
            self.ser = None
        else:
            if serial is None:
                sys.exit("pyserial missing: use the ESP-IDF python env")
            # default DTR/RTS on purpose (see module docstring)
            self.ser = serial.Serial(port, 115200, timeout=0.2)
            threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        while True:
            try:
                data = self.ser.read(4096)
            except Exception as e:  # port vanished (usbipd detach, reset)
                self._logline(f"[bridge] read error: {e}")
                time.sleep(1)
                continue
            if data:
                text = data.decode("utf-8", errors="replace")
                with self.lock:
                    self.buf.append(text)
                c = clean(text)
                if c:
                    self._logline(c)

    def _logline(self, s):
        self.log.write(s + "\n")
        self.log.flush()

    def run_cmd(self, cmd: str) -> str:
        if cmd not in ALLOWED:
            return f"REJECTED: '{cmd}' is not in the bridge allowlist {sorted(ALLOWED)}"
        if self.fake:
            return f"[fake] would send: {cmd}"
        with self.lock:
            self.buf.clear()
        self._logline(f"[bridge] >>> {cmd}")
        self.ser.write((cmd + "\r\n").encode())
        time.sleep(self.collect_s)
        with self.lock:
            out = "".join(self.buf)
            self.buf.clear()
        return clean(out)

    def loop(self, once=False):
        print(f"[bridge] watching {self.req}  (Ctrl+C to stop)", flush=True)
        while True:
            for f in sorted(self.req.glob("*.cmd")):
                rid = f.stem
                try:
                    cmd = f.read_text(encoding="utf-8").strip().splitlines()[0][:80] if f.stat().st_size else ""
                except (OSError, IndexError):
                    cmd = ""
                f.unlink(missing_ok=True)
                if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", rid):
                    continue
                result = self.run_cmd(cmd)
                tmp = self.resp / f"{rid}.tmp"
                tmp.write_text(f"$ {cmd}\n{result}\n", encoding="utf-8")
                os.replace(tmp, self.resp / f"{rid}.out")
                print(f"[bridge] {rid}: {cmd!r} -> {len(result)} chars", flush=True)
            now = time.time()
            for old in self.resp.glob("*.out"):
                try:
                    if now - old.stat().st_mtime > RESPONSE_TTL_S:
                        old.unlink()
                except OSError:
                    pass
            if once:
                return
            time.sleep(0.2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", default="/dev/ttyACM0")
    ap.add_argument("--req-dir", default=str(Path(__file__).resolve().parents[2] / ".serial-bridge"))
    ap.add_argument("--out-dir", default=str(Path.home() / ".serial-bridge-out"))
    ap.add_argument("--collect", type=float, default=2.5, help="seconds to collect output per command")
    ap.add_argument("--fake", action="store_true", help="no serial port; for testing the file protocol")
    ap.add_argument("--once", action="store_true", help="process pending requests once and exit")
    a = ap.parse_args()
    Bridge(a.port, Path(a.req_dir), Path(a.out_dir), a.collect, a.fake).loop(once=a.once)


if __name__ == "__main__":
    main()

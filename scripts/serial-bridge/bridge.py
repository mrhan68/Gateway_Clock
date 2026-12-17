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

Usage (one bridge per board):
  PY=~/.espressif/python_env/idf5.3_py3.11_env/bin/python
  $PY scripts/serial-bridge/bridge.py                      # gateway, /dev/ttyACM0
  $PY scripts/serial-bridge/bridge.py --profile sim        # simulator, /dev/ttyACM1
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

# Each profile = one board: its own allowlist and its own request/output dirs.
# Exact commands are sent as-is; patterns must match the WHOLE command.
TEST_ID = r"(?:sim|fake|test)-[a-z0-9-]{1,20}"
MAC = r"[0-9A-F]{2}(?::[0-9A-F]{2}){5}"
NUM = r"-?\d{1,3}(?:\.\d{1,2})?"
PROFILES = {
    # Smart Clock gateway. Read-only CLI commands, plus operator-approved test
    # actions. Anything that writes config, drives relays or wipes storage is
    # absent: "config show" (prints the claim PIN, Wi-Fi/SoftAP passwords, API
    # key), "config set", "factory-reset", "relay ...", "wifi reset".
    "gateway": {
        "port": "/dev/ttyACM0", "req": ".serial-bridge", "out": ".serial-bridge-out",
        "exact": {
            "help", "status", "time",
            "wifi status", "mqtt status", "ble status", "relay status",
            "rule list", "schedule list",
            "sd status", "sd queue",
            # "sd diag" removed 2026-12-17: it turns the SD SPI pins into plain
            # GPIO inputs and breaks a mounted card (I/O error until reboot).
            # FSD GPIO 4 dismiss check: rings the buzzer, writes no config.
            "schedule test", "alarm dismiss",
            # GOAL-018 A2/A3 (operator-approved 2026-12-15)
            "reboot",
        },
        # GOAL-018/019 (operator-approved 2026-12-15): test-sensor registration
        # only, i.e. ids prefixed sim-/fake-/test-, with an optional MAC.
        "patterns": [rf"ble reg {TEST_ID}(?: {MAC})?"],
    },
    # qwen-iot-simulator board 2 (BLE advertiser). BLE payload and advertising
    # control only. Its Wi-Fi/MQTT commands ("wifi connect", "mqtt config",
    # "mqtt cmd", "gw poll", "scenario ...") are absent on purpose: "mqtt cmd"
    # would drive the gateway's relays.
    "sim": {
        "port": "/dev/ttyACM1", "req": ".serial-bridge-sim", "out": ".serial-bridge-sim-out",
        "exact": {"help", "status", "reboot", "adv start", "adv stop", "send"},
        "patterns": [
            rf"set dev {TEST_ID}",
            r"set fmt (?:181a|bthome|mfg)",
            rf"set temp {NUM}", rf"set hum {NUM}", r"set batt \d{1,3}",
            r"adv interval \d{2,5}",
            rf"send {NUM}(?: {NUM})?",
        ],
    },
}


def allowed(profile: dict, cmd: str) -> bool:
    return cmd in profile["exact"] or any(re.fullmatch(p, cmd) for p in profile["patterns"])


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
    def __init__(self, profile: dict, port, req_dir: Path, out_dir: Path, collect_s: float, fake: bool):
        self.profile = profile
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
            self.port = port
            self.ser = self._open()
            threading.Thread(target=self._reader, daemon=True).start()

    def _open(self):
        # default DTR/RTS on purpose (see module docstring)
        return serial.Serial(self.port, 115200, timeout=0.2)

    def _reader(self):
        while True:
            try:
                data = self.ser.read(4096)
            except Exception as e:  # port vanished: USB unplugged / usbipd detached
                self._logline(f"[bridge] port lost: {e}; waiting for {self.port}")
                try:
                    self.ser.close()
                except Exception:
                    pass
                while True:  # reopen as soon as the device node is back
                    time.sleep(0.1)
                    if not os.path.exists(self.port):
                        continue
                    try:
                        self.ser = self._open()
                        self._logline(f"[bridge] port reopened: {self.port}")
                        break
                    except Exception:
                        continue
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
        if not allowed(self.profile, cmd):
            return (f"REJECTED: '{cmd}' is not allowed by this bridge profile. "
                    f"exact={sorted(self.profile['exact'])} patterns={self.profile['patterns']}")
        if self.fake:
            return f"[fake] would send: {cmd}"
        with self.lock:
            self.buf.clear()
        self._logline(f"[bridge] >>> {cmd}")
        try:
            self.ser.write((cmd + "\r\n").encode())
        except Exception as e:
            return f"ERROR: port not available ({e}); the board is reconnecting, retry"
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
    ap.add_argument("--profile", choices=sorted(PROFILES), default="gateway")
    ap.add_argument("--port", help="default: the profile's port")
    ap.add_argument("--req-dir", help="default: <repo>/<profile req dir>")
    ap.add_argument("--out-dir", help="default: ~/<profile out dir>")
    ap.add_argument("--collect", type=float, default=2.5, help="seconds to collect output per command")
    ap.add_argument("--fake", action="store_true", help="no serial port; for testing the file protocol")
    ap.add_argument("--once", action="store_true", help="process pending requests once and exit")
    a = ap.parse_args()
    prof = PROFILES[a.profile]
    req = Path(a.req_dir) if a.req_dir else Path(__file__).resolve().parents[2] / prof["req"]
    out = Path(a.out_dir) if a.out_dir else Path.home() / prof["out"]
    Bridge(prof, a.port or prof["port"], req, out, a.collect, a.fake).loop(once=a.once)


if __name__ == "__main__":
    main()

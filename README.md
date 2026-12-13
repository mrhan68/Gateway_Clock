# Smart Clock & Wireless Smart Home IoT Gateway

ESP32-S3 smart clock and edge gateway: reads BLE temperature/humidity sensors, runs local automation rules and schedules, drives 4 relays with safety interlocks, shows status on an OLED, and syncs with a cloud backend over MQTT (TLS). A React web app manages the gateway from the cloud; an on-device web page manages it from the LAN.

---

## 1. System Overview

```
┌──────────────────────────────┐                     ┌──────────────────────────────────┐
│        Local (LAN)           │                     │              Cloud               │
│                              │                     │                                  │
│  On-device Web UI            │                     │  Web App (React 18 + Vite)       │
│  http://<gateway-ip>/        │                     │  GitHub Pages                    │
│        │ HTTP + X-API-Key    │                     │        │ REST + JWT              │
│        ▼                     │                     │        ▼                         │
│  ESP32-S3 Gateway ───────────┼── MQTTS :8883 ──►  EMQX Cloud  ◄── MQTTS ── Backend    │
│  (ESP-IDF 5.3.1, FreeRTOS)   │                     │   broker            (Node/Express │
│        ▲                     │                     │                      on Render)   │
│        │ BLE passive scan    │                     │                         │ Prisma  │
│  BLE sensors (temp/hum)      │                     │                         ▼         │
│                              │                     │               PostgreSQL (Aiven)  │
└──────────────────────────────┘                     └──────────────────────────────────┘
```

- The MQTT broker is an **external EMQX Cloud** instance. The backend (`website/backend/src/mqtt/broker.js`) is an MQTT **client** that subscribes to `gateway/+/...`; it does not embed a broker.
- The gateway works **offline**: rules, schedules, alarms, relay interlocks and the local web UI do not need the Internet.

---

## 2. Hardware

| Item | Value (from code) |
|---|---|
| MCU | ESP32-S3, 16 MB flash, CPU 160 MHz. PSRAM is **not** enabled (`CONFIG_SPIRAM` unset). |
| Console | Native USB Serial/JTAG (`/dev/ttyACM0` on Linux), 115200 baud |
| I2C0 (SDA 8, SCL 9, 400 kHz) | OLED SSD1327 `0x3C`, RTC DS3231 `0x68` (both optional — firmware falls back to virtual display / SNTP clock) |
| MicroSD (SPI) | CS 10, MOSI 11, CLK 12, MISO 13 |
| Relays (active-high, boot LOW) | GPIO 15 = Fan, 16 = Heater, 17 = Dehumidifier, 18 = Aux/Light |
| Buzzer | GPIO 5, active-low, external 12 kΩ pull-up to 3.3 V (silent during reset) |
| Buttons | GPIO 0 (BOOT): during alarm short press = snooze 9 min, hold 2 s = dismiss; otherwise hold 5 s = **factory reset** (see 3.4). GPIO 4 (active-high): next OLED page. GPIO 7 (active-low, internal pull-up, button to GND): hold 3 s = open the SoftAP for 10 min without changing any config |
| On-board RGB LED | Turned off at boot (`board_led.c`, GPIO 48 on DevKitC-1) |

Wiring details: [docs/HARDWARE_WIRING_GUIDE.md](docs/HARDWARE_WIRING_GUIDE.md).

### Relay safety rules (`relay_controller.c`)

| Rule | Behaviour |
|---|---|
| Max continuous ON | Fan 4 h, Heater 30 min, Dehumidifier 60 min, Aux unlimited |
| Fan ON while Heater ON | Heater is cut immediately (cooling wins), heater locked out 300 s |
| Heater ON while Fan ON | Rejected |
| Dehumidifier (compressor) | Must stay OFF 180 s before turning ON again |
| Heater safety cutoff | On invalid sensor data, sensor offline alert, or no valid BLE data for 60 s → OFF + 300 s lockout |
| OFF commands | Always immediate, bypass cooldowns |

---

## 3. Firmware

Source: `firmware/main/` (ESP-IDF project `smart_clock_gateway`).

### 3.1 Modules

| File | Role |
|---|---|
| `main.c` | Boot sequence (17 steps: NVS → relays LOW → event bus → … → dispatcher last) |
| `event_bus.c/.h` | Central queue (64 slots, max 8 handlers per event). Producer `malloc`s payload, dispatcher `free`s it. |
| `supervisor.c/.h` | Software heartbeat watchdog for 7 tasks (mask `0x7F`); a task silent > 15 s → crash dump to RTC memory + restart |
| `relay_controller.c/.h` | 4 relays, interlocks, safety timer (1 s) |
| `rule_engine.c/.h` | IF-THEN threshold rules with hysteresis, edge trigger, cooldown, 30-min manual override; stored in `/spiffs` |
| `scheduler.c/.h` | Daily alarms and scheduled relay actions |
| `ble_adapter.c/.h` | NimBLE passive scanner; parses ESS `0x181A`, BTHome v2, and `TEMP:` manufacturer strings |
| `display.c/.h` | OLED pages 1/4 clock + temp/hum, 2/4 upcoming schedules, 3/4 relay status, 4/4 cloud pairing (IMEI + PIN); SoftAP setup screen; buzzer, buttons, alarm snooze |
| `rtc.c/.h` | DS3231 + SNTP (`pool.ntp.org`, `time.google.com`), default TZ `ICT-7` |
| `storage.c/.h` | SPIFFS mount (`/spiffs`) |
| `sd_logger.c/.h` | MicroSD CSV log + binary store-and-forward queue (`sync_queue.bin`, logic in `sync_queue.c`: ≤ 50 000 records, oldest dropped, file shrinks when empty). Backfill sends 20 records per `telemetry/batch` and advances only on PUBACK |
| `storage.c`, `storage_ab.c` | Rules/schedules on SPIFFS as two CRC-checked copies (`<name>.a`/`.b`); the newest valid copy wins |
| `rtc_tz.c` | Timezone table (IANA → POSIX); unknown zones are rejected |
| `config_manager.c/.h` | NVS config, IMEI (derived from MAC, Luhn-valid), claim PIN, local API key |
| `wifi_provisioning.c/.h` | STA + SoftAP `SmartClock-Setup` (192.168.4.1, always WPA2) captive portal; SoftAP turns off after 5 min of stable STA and back on after STA is lost > 2 min, when no Wi-Fi is saved, or via GPIO 7 |
| `web_server.c/.h` | On-device web UI + REST API + OTA upload |
| `mqtt_adapter.c/.h`, `uplink.c/.h` | MQTT client (TLS, LWT) and periodic telemetry (default every 10 s) |
| `serial_cli.c/.h` | Serial console (`help` lists commands) |
| `board_led.c`, `led_strip_encoder.c` | On-board WS2812 LED control |

### 3.2 Tasks

| Task | Core | Prio | Supervised |
|---|:-:|:-:|:-:|
| `supervisor_task` | 0 | 7 | — |
| `event_dispatcher` | 0 | 6 | ✓ |
| `ble_scan_task` | 0 | 5 | ✓ |
| `scheduler_task` | 0 | 4 | ✓ |
| `display_task` | 0 | 3 | ✓ |
| `sd_log_task` | 1 | 4 | ✓ |
| `uplink_task` | 1 | 3 | ✓ |
| `serial_cli_task` | 1 | 2 | ✓ |

### 3.3 Flash layout (`partitions.csv`)

| Name | Offset | Size |
|---|---|---|
| nvs | 0x9000 | 24 KB |
| otadata | 0xF000 | 8 KB |
| phy_init | 0x11000 | 4 KB |
| factory | 0x20000 | 2 MB |
| ota_0 | 0x220000 | 2 MB |
| ota_1 | 0x420000 | 2 MB |
| storage (SPIFFS) | 0x620000 | 2 MB |

### 3.4 Local REST API (port 80)

Write endpoints require header `X-API-Key: <key>` (key is generated on first boot; read it with the serial command `config show`, change with `config set apikey <key>`). Wi-Fi endpoints also accept requests coming through the SoftAP without a key. `/api/status` includes `claim_pin` only for SoftAP clients or with a valid key.

SoftAP password: a per-device 10-character password generated on first boot and shown **only on the OLED** setup page, unless you set your own (≥ 8 characters). The SoftAP is never open.

| Method | Path | Auth |
|---|---|---|
| GET | `/`, `/api/status`, `/api/telemetry`, `/api/devices`, `/api/rules`, `/api/schedules`, `/scan` | none |
| POST | `/api/relay`, `/api/rules`, `/api/rules/test`, `/api/schedules`, `/api/alarm`, `/api/time`, `/api/mqtt/control`, `/api/softap/set_password` | API key |
| DELETE | `/api/rules`, `/api/schedules` | API key |
| GET/POST | `/api/wifi/saved`, `/api/wifi/save`, `/api/wifi/delete`, `/api/wifi/connect`, `/save` | API key or SoftAP client |
| POST | `/api/system/reboot`, `/api/system/factory_reset`, `/api/system/ota` | API key |

**Factory reset** — one behaviour for all three triggers: BOOT held 5 s, CLI `system factory-reset confirm`, `POST /api/system/factory_reset` with body `{"confirm":true}`. It wipes rules, schedules, saved Wi-Fi networks, the user SoftAP password, `sync_queue.bin` and old SD config files; it generates a new claim PIN and API key; it keeps the gateway id, IMEI, the device SoftAP password, timezone, MQTT URI and CSV logs. The OLED shows `FACTORY RESET`, the board reboots, and on the next MQTT connection it publishes `system/factory_reset` so the cloud unclaims it. You must claim the gateway again afterwards.

### 3.5 MQTT topics

Prefix: `gateway/<gateway_id>/` (default `gateway_id` = `gw_smartclock_01`; set a unique one per device with `config set gwid <id>`).

| Direction | Topic suffix | Content |
|---|---|---|
| Gateway → cloud | `status` | `online` / `offline` (retained, LWT) |
| Gateway → cloud | `announce` | gateway_id, IMEI, MAC, claim PIN, firmware version, `reset_reason` (retained) |
| Gateway → cloud | `telemetry`, `telemetry/batch` | live / backfilled sensor and system data |
| Gateway → cloud | `events`, `alarm` | relay state changes, alarm events |
| Gateway → cloud | `device/<id>/command_ack` | command result |
| Gateway → cloud | `schedule/sync`, `rules/sync` | local edits pushed to cloud |
| Cloud → gateway | `device/<id>/command` | `{"command":"ON|OFF|TOGGLE","command_id":...}` |
| Cloud → gateway | `config/schedule` | schedules, rules, timezone, BLE sensor list |
| Cloud → gateway | `system/unclaim` | rotate claim PIN and re-announce |

---

## 4. Cloud

### 4.1 Backend (`website/backend`)

Node.js + Express 4, Prisma 5 (PostgreSQL), `mqtt` client, JWT auth. Deployed on Render via `render.yaml`.

| Mount | Endpoints |
|---|---|
| `/health`, `/` | health check, service info |
| `/auth` | `POST /login`, `POST /register`, `GET /me` |
| `/api/v1/gateways` | `GET /`, `POST /`, `POST /claim`, `POST /:gateway_id/unclaim`, `GET /:gateway_id`, `PUT /:gateway_id` |
| `/api/v1/gateways/:gateway_id` | `devices` (CRUD + `POST /devices/:device_id/command`), `schedules` (CRUD + `PATCH /schedules/:id/toggle`), `rules` (CRUD), `GET /events`, `GET /devices/:device_id/telemetry`, `POST /telemetry/backfill` |

- Authentication is on by default. It is off only with `REQUIRE_AUTH=false`, and never when `NODE_ENV=production`. The server refuses to start without `JWT_SECRET`.
- Every route with `:gateway_id` checks that the gateway belongs to the logged-in user. Another user's gateway and a non-existent one both return `404 GATEWAY_NOT_FOUND`.
- The backend never creates rules or schedules on its own. Limits match the firmware: 16 rules, 16 schedules and 16 BLE sensors per gateway (400 beyond that).
- MQTT: with `MQTT_CLIENT_ID` set (Render), the backend uses that client id and a persistent session, so EMQX keeps QoS 1 messages while Render sleeps. Leave it unset locally.
- `gateway/{id}/system/factory_reset` from a gateway unclaims it and deletes its rules, schedules and devices.
- `TelemetryLog` rows older than `TELEMETRY_RETENTION_DAYS` (default 30) are deleted at startup and every 24 h.
- Claiming a gateway: user enters the IMEI + 6-character pairing PIN shown on the OLED / setup page. PIN expires after 24 h; 10 attempts per 15 min per IP.
- Database models (`prisma/schema.prisma`): `User`, `Gateway`, `Device`, `Schedule`, `AutomationRule`, `EventLog`, `TelemetryLog`.

Environment variables (see `website/backend/.env.example` and `.env.example` at repo root): `DATABASE_URL`, `MQTT_URI`, `MQTT_USER`, `MQTT_PASS`, `JWT_SECRET` (required), `REQUIRE_AUTH`, `MQTT_CLIENT_ID`, `TELEMETRY_RETENTION_DAYS`, `ALLOWED_ORIGIN` (optional CORS list), `PORT`.

### 4.2 Web app (`website/web-app`)

React 18, React Router 6, Vite 5, TailwindCSS 3, axios. Pages: Login, Dashboard, Devices, Schedules, Rules, Events, Settings. Deployed to GitHub Pages by `.github/workflows/deploy-pages.yml` with `VITE_API_URL=https://smartclock-backend.onrender.com`.

---

## 5. Repository Layout

```text
qwen-test/
├── firmware/                  ESP32-S3 firmware (ESP-IDF 5.3.1)
│   ├── CMakeLists.txt, sdkconfig.defaults, partitions.csv
│   └── main/                  C modules (see §3.1), secrets.example.h
├── test/host/                 C host tests (gcc + stubs)
├── tests/host/                Python host checks (pytest)
├── scripts/                   Serial monitor and on-hardware test scripts
├── website/
│   ├── backend/               Express API + MQTT client + Prisma
│   └── web-app/               React management app
├── docs/                      Architecture, ADRs, API, wiring, user manual
├── fsd-smart-clock-gateway.md Functional specification (FSD)
├── docker-compose.yml         Local Postgres + backend + frontend
├── render.yaml                Render deployment
└── .github/workflows/         CI + GitHub Pages deploy
```

---

## 6. Quick Start

### 6.1 Firmware

```bash
cp firmware/main/secrets.example.h firmware/main/secrets.h   # fill in MQTT broker URI / user / password
```

```bash
cd firmware && idf.py set-target esp32s3 && idf.py build
```

```bash
cd firmware && idf.py -p /dev/ttyACM0 flash monitor
```

Manual flashing with esptool (offsets match `partitions.csv`):

```bash
esptool.py --chip esp32s3 -p /dev/ttyACM0 -b 460800 --before default_reset --after hard_reset write_flash --flash_mode dio --flash_size 16MB --flash_freq 40m 0x0 build/bootloader/bootloader.bin 0x8000 build/partition_table/partition-table.bin 0xf000 build/ota_data_initial.bin 0x20000 build/smart_clock_gateway.bin
```

First boot: connect to Wi-Fi `SmartClock-Setup`, open `http://192.168.4.1/`, pick your Wi-Fi network. Or use the serial console: `config set wifi <ssid> <pass>`.

Useful serial commands: `help`, `status`, `config show`, `wifi status`, `mqtt status`, `relay status`, `rule list`, `schedule list`, `sd status`, `wifi ap [min]` (open SoftAP), `reboot`. Every boot prints `[BOOT] reset_reason=… bootloop=N`; abnormal resets are appended to `/sdcard/logs/crash.log`. Three abnormal resets in a row → safe mode (rules and schedules not loaded, OLED shows `SAFE MODE`).

### 6.2 Backend

```bash
cd website/backend && npm install && cp .env.example .env
```

Edit `.env` (`DATABASE_URL`, `MQTT_URI`, `MQTT_USER`, `MQTT_PASS`, `JWT_SECRET`), then:

```bash
cd website/backend && npx prisma db push && npm run dev
```

REST API on `http://localhost:3000`.

### 6.3 Web app

```bash
cd website/web-app && npm install && npm run dev
```

Opens on `http://localhost:5173`.

### 6.4 Docker (local)

`docker-compose.yml` starts Postgres, backend (port 3000) and frontend (port 8080). Add `MQTT_URI`, `MQTT_USER`, `MQTT_PASS` to the backend environment — they are not set in the compose file.

```bash
docker compose up --build
```

---

## 7. Testing

| Suite | Command | What it covers |
|---|---|---|
| C host tests | `make -C test/host` | 20 tests. Compiles the real `rule_engine.c` and `config_manager.c`; relay interlock, BLE parser, scheduler snooze and monotonic timing tests run against copies of the logic inside the test files. |
| Python host checks | `pytest tests/host/ -q` | Struct-size assertions (`test_native_assertions.py`) |
| Backend | `cd website/backend && npm test` | 65 Jest tests: auth, claim/unclaim, MQTT handlers, API compliance |
| Frontend | `cd website/web-app && npm run lint && npm run build` | Lint + production build |
| On hardware | `python scripts/test_bareboard_suite.py [port]` | Serial-driven checks on a connected board (default `/dev/ttyACM0`) |
| On hardware | `python scripts/test_ble_battery.py`, `scripts/test_cfg_and_fallback.py` | BLE scanner, config fallback |
| On hardware | `python scripts/test_local_auth.py --host <gateway-ip>` | Local REST API key enforcement |

CI (`.github/workflows/ci.yml`) runs the C host tests, pytest + ruff, backend Jest, and frontend lint/build on every push and PR. Firmware is **not** built in CI.

---

## 8. Documentation

- Functional specification: [fsd-smart-clock-gateway.md](fsd-smart-clock-gateway.md)
- Architecture: [docs/architecture/](docs/architecture/), ADRs: [docs/adr/](docs/adr/)
- Method / standards: [docs/Method/project/architecture.md](docs/Method/project/architecture.md), [docs/Method/project/testing-standard.md](docs/Method/project/testing-standard.md)
- Cloud API: [docs/api/API-Guide.md](docs/api/API-Guide.md), [docs/api/SmartClockAPI.yaml](docs/api/SmartClockAPI.yaml)
- Hardware wiring: [docs/HARDWARE_WIRING_GUIDE.md](docs/HARDWARE_WIRING_GUIDE.md)
- IoT device integration: [docs/IOT_DEVICE_INTEGRATION_GUIDE.md](docs/IOT_DEVICE_INTEGRATION_GUIDE.md)
- User manual: [docs/UserDocumentation/User-Manual.md](docs/UserDocumentation/User-Manual.md)

Some files in `docs/` predate the current code; when they disagree, the code is authoritative.

---

## 9. Methodology

Developed with the AI Closed-Loop Programming (AICLP) workflow in manual-test mode — see [CLAUDE.md](CLAUDE.md) and [AGENTS.md](AGENTS.md).

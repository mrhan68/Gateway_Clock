-- =============================================================================
-- Smart Clock Gateway — Aiven PostgreSQL Reset Script
-- =============================================================================
-- Run this script directly in TablePlus or Aiven Console Query Editor
-- connected to your Aiven PostgreSQL database.
--
-- IMPORTANT:
--   - Choose EITHER Mode A (Recommended) OR Mode B below.
--   - By default, Mode A is uncommented and Mode B is commented out so running
--     the whole file executes Mode A safely.
--   - After truncating, reboot the ESP32-S3 (or run `config reset-pin` via
--     serial CLI to also rotate the PIN) so the gateway re-publishes
--     `gateway/<id>/announce` and appears as `unclaimed` for fresh pairing.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Mode A (Recommended): Keep User accounts, wipe all Gateway/Device/Schedule/
-- AutomationRule/EventLog/TelemetryLog rows and reset ID sequences.
-- User can log in immediately and pair the gateway fresh via IMEI + PIN.
-- -----------------------------------------------------------------------------
BEGIN;
TRUNCATE TABLE "TelemetryLog", "EventLog", "AutomationRule", "Schedule", "Device", "Gateway" RESTART IDENTITY CASCADE;
COMMIT;

-- -----------------------------------------------------------------------------
-- Mode B (Full Wipe): Also wipe User accounts so you start completely from
-- the Register screen. Uncomment the 3 lines below (and comment out Mode A
-- above) if you want to erase all users as well.
-- -----------------------------------------------------------------------------
-- BEGIN;
-- TRUNCATE TABLE "TelemetryLog", "EventLog", "AutomationRule", "Schedule", "Device", "Gateway", "User" RESTART IDENTITY CASCADE;
-- COMMIT;

#!/usr/bin/env python3
"""Sign an ESP32-S3 firmware .bin with an ECDSA-P256 SHA-256 128-byte SOTA trailer."""

import argparse
import hashlib
import os
import struct
import subprocess
import sys
import tempfile

OTA_TRAILER_MAGIC = b"SOTA"
OTA_TRAILER_VERSION = 1
OTA_TRAILER_SIZE = 128
OTA_MAX_SIG_LEN = 120


def sign_digest_openssl(bin_path: str, key_path: str) -> bytes:
    with tempfile.NamedTemporaryFile(delete=False) as tmp:
        sig_path = tmp.name
    try:
        subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", key_path, "-out", sig_path, bin_path],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        with open(sig_path, "rb") as f:
            return f.read()
    finally:
        if os.path.exists(sig_path):
            os.unlink(sig_path)


def build_trailer(sig_der: bytes) -> bytes:
    if not (8 <= len(sig_der) <= OTA_MAX_SIG_LEN):
        raise ValueError(f"Unexpected ECDSA DER signature length: {len(sig_der)}")
    header = OTA_TRAILER_MAGIC + struct.pack("<BBH", OTA_TRAILER_VERSION, 0, len(sig_der))
    padding = b"\x00" * (OTA_MAX_SIG_LEN - len(sig_der))
    trailer = header + sig_der + padding
    assert len(trailer) == OTA_TRAILER_SIZE
    return trailer


def main() -> int:
    parser = argparse.ArgumentParser(description="Sign firmware .bin with 128-byte SOTA ECDSA-P256 trailer.")
    parser.add_argument("input", help="Path to unsigned firmware .bin")
    parser.add_argument(
        "-k",
        "--key",
        required=True,
        help="Path to ECDSA-P256 private key PEM stored outside the repository",
    )
    parser.add_argument("-o", "--output", help="Output signed .bin path (default: <input>.signed.bin)")
    args = parser.parse_args()

    if not os.path.isfile(args.input):
        print(f"Error: input file not found: {args.input}", file=sys.stderr)
        return 1
    if not os.path.isfile(args.key):
        print(f"Error: signing key not found: {args.key}", file=sys.stderr)
        return 1

    if args.output:
        out_path = args.output
    elif args.input.endswith(".bin"):
        out_path = args.input[:-4] + ".signed.bin"
    else:
        out_path = args.input + ".signed.bin"

    with open(args.input, "rb") as f:
        fw_bytes = f.read()

    if len(fw_bytes) == 0:
        print("Error: input firmware file is empty", file=sys.stderr)
        return 1

    digest_hex = hashlib.sha256(fw_bytes).hexdigest()
    sig_der = sign_digest_openssl(args.input, args.key)
    trailer = build_trailer(sig_der)

    with open(out_path, "wb") as f:
        f.write(fw_bytes)
        f.write(trailer)

    print(
        f"Signed OK: {args.input} ({len(fw_bytes)} B) -> {out_path} ({len(fw_bytes) + len(trailer)} B), "
        f"sig_len={len(sig_der)}, sha256={digest_hex}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())

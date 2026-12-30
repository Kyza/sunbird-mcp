#!/usr/bin/env bash
# End-to-end check of the native bridge with no Sunbird process needed:
# dlopen target/debug/libsunbird_mcp.so through the Sunbird native ABI, act as the
# JS plugin through poll/result, and drive the real MCP server over HTTP.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
LIB=${SUNBIRD_MCP_NATIVE_LIB:-$ROOT/target/debug/libsunbird_mcp.so}

cargo build --manifest-path "$ROOT/Cargo.toml" -p sunbird-mcp
exec python3 "$ROOT/scripts/native-smoke.py" "$LIB"

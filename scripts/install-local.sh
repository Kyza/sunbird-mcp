#!/usr/bin/env bash
# Builds the release native bridge and the plugin Bundle, and puts the bridge into
# Sunbird's native cache under its SHA-256 name so Sunbird loads the local build
# instead of downloading the release URL.
#
# It does not touch a running Sunbird/Discord process and does not install the
# Bundle into the live plugins directory; load plugin/sunbird-mcp.js yourself
# (User Settings -> Sunbird -> custom plugins -> Choose .js files), or copy it into
# Sunbird's plugins directory AND PUT it through the debug shell.
#
# Environment:
#   SUNBIRD_NATIVE_CACHE   override the cache directory
#                           (default: ${XDG_DATA_HOME:-~/.local/share}/discord-phoenix/sunbird/native)
#   SUNBIRD_MCP_NATIVE_URL override the https URL baked into the Bundle
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CACHE=${SUNBIRD_NATIVE_CACHE:-${XDG_DATA_HOME:-$HOME/.local/share}/discord-phoenix/sunbird/native}
case "$(uname -s)" in
  Darwin) LIB_NAME=libsunbird_mcp.dylib ;;
  MINGW* | MSYS* | CYGWIN*) LIB_NAME=sunbird_mcp.dll ;;
  *) LIB_NAME=libsunbird_mcp.so ;;
esac

cargo build --manifest-path "$ROOT/Cargo.toml" --release -p sunbird-mcp
LIB="$ROOT/target/release/$LIB_NAME"
if [ ! -f "$LIB" ]; then
  echo "native bridge not found at $LIB" >&2
  exit 1
fi
SHA=$(sha256sum "$LIB" | cut -d' ' -f1)
mkdir -p "$CACHE"
install -m 600 "$LIB" "$CACHE/$SHA.so"

(cd "$ROOT/plugin" && npm run typecheck && npm run build)

echo "native bridge: $CACHE/$SHA.so"
echo "sha256:        $SHA"
echo "bundle:        $ROOT/plugin/sunbird-mcp.js"
echo
echo "Install the Bundle in Discord: User Settings -> Sunbird -> custom plugins ->"
echo "Choose .js files -> $ROOT/plugin/sunbird-mcp.js, then accept the native-code prompt."
echo "If replacing an already loaded plugin, copy the Bundle into Sunbird's plugins"
echo "directory and PUT it through the debug shell (see AGENTS.md)."

#!/usr/bin/env bash
# Set a sunbird-mcp setting, or press its Reconnect button, through Sunbird's debug shell.
#
# Needed because pressing "Edit" on a setting segfaults Sunbird on this build
# (errmon-native-crash.json records code 11 in the settings modal).
#
#   ./scripts/plugin-setting.sh key_name hermes        name the next API key
#   ./scripts/plugin-setting.sh --press generate_key  generate and copy a key
#   ./scripts/plugin-setting.sh --press show_keys     list keys (Copy/Revoke/Generate)
#   ./scripts/plugin-setting.sh --press restart_bridge
#
# Requires the debug shell: open DevTools once (Settings → Sunbird → Open DevTools).
set -euo pipefail

NAME=sunbird-mcp
DIR="${XDG_DATA_HOME:-$HOME/.local/share}/discord-phoenix/sunbird"
TOKEN=$(cat "$DIR/debug-shell-token")
URL="http://127.0.0.1:4242/plugins/$NAME"

json() { python3 -c 'import json,sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' "$@"; }
post() { curl -sf -X POST -H "X-Sunbird-Token: $TOKEN" --data-binary "$2" "$URL/$1"; echo; }

case "${1:-}" in
  --press) post press "$(json key "$2")" ;;
  --on)    post setting "$(python3 -c 'import json,sys; print(json.dumps({"key": sys.argv[1], "value": True}))' "$2")" ;;
  --off)   post setting "$(python3 -c 'import json,sys; print(json.dumps({"key": sys.argv[1], "value": False}))' "$2")" ;;
  "" | -h | --help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' ;;
  *)       post setting "$(json key "$1" value "$2")" ;;
esac

#!/usr/bin/env bash
# Manual end-to-end check: bridge + a fake plugin + an MCP client, all with curl.
set -euo pipefail

PORT=${PORT:-8787}
BASE="http://127.0.0.1:$PORT"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BIN=${BIN:-$ROOT/target/debug/sunbird-mcp}
[ -x "$BIN" ] || cargo build --manifest-path "$ROOT/Cargo.toml" -p sunbird-mcp

CONFIG=$(mktemp -d)
export XDG_CONFIG_HOME=$CONFIG
"$BIN" --port "$PORT" >"$CONFIG/server.log" 2>&1 &
SERVER=$!
PLUGIN_PID=
cleanup() {
    [ -n "${PLUGIN_PID:-}" ] && kill "$PLUGIN_PID" 2>/dev/null || true
    kill "$SERVER" 2>/dev/null || true
    rm -rf "$CONFIG"
}
trap cleanup EXIT

for _ in $(seq 1 100); do [ -f "$CONFIG/sunbird-mcp/secret" ] && break; sleep 0.05; done
SECRET=$(cat "$CONFIG/sunbird-mcp/secret")
api() { curl -sS -H "x-bridge-secret: $SECRET" "$@"; }

for _ in $(seq 1 100); do
    [ "$(api -o /dev/null -w '%{http_code}' "$BASE/health")" = 200 ] && break
    sleep 0.05
done
echo "health: $(api "$BASE/health")"

api -X POST -H 'content-type: application/json' -d '{"switches":[
  "read_messages","read_channels","read_guilds","read_users",
  "send","edit","delete","react","presence","eval"]}' "$BASE/switches"
echo

# Fake plugin: hold /next and answer every http op with a canned Discord body.
(
    while true; do
        body=$(curl -sS -H "x-bridge-secret: $SECRET" "$BASE/next?wait=5" 2>/dev/null) || exit 0
        [ -n "$body" ] || { sleep 0.1; continue; }
        id=$(printf '%s' "$body" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])') || continue
        curl -sS -H "x-bridge-secret: $SECRET" -H 'content-type: application/json' \
            -d "{\"id\":\"$id\",\"ok\":true,\"value\":{\"status\":200,\"body\":\"[{\\\"id\\\":\\\"42\\\",\\\"channel_id\\\":\\\"123\\\",\\\"content\\\":\\\"hello from smoke\\\",\\\"author\\\":{\\\"id\\\":\\\"7\\\",\\\"username\\\":\\\"tester\\\"}}]\"}}" \
            "$BASE/result" >/dev/null
    done
) &
PLUGIN_PID=$!

HDRS="$CONFIG/init.headers"
curl -sS -D "$HDRS" -o "$CONFIG/init.json" \
    -H 'accept: application/json, text/event-stream' -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' \
    "$BASE/mcp"
SESSION=$(awk 'tolower($1)=="mcp-session-id:" {gsub("\r",""); print $2}' "$HDRS")
[ -n "$SESSION" ] || { echo "FAIL: no mcp-session-id"; cat "$CONFIG/init.json"; exit 1; }

# rmcp answers initialize as SSE; accept either SSE or bare JSON.
json_of() {
    python3 -c '
import json, sys
text = sys.stdin.read().strip()
try:
    payload = json.loads(text)
except json.JSONDecodeError:
    payload = None
if payload is None:
    for line in reversed(text.splitlines()):
        if line.startswith("data: "):
            candidate = line[6:].strip()
            if not candidate:
                continue
            try:
                payload = json.loads(candidate)
                break
            except json.JSONDecodeError:
                continue
if payload is None:
    sys.exit("no JSON-RPC payload in response: " + text)
print(json.dumps(payload))
'
}
VERSION=$(json_of <"$CONFIG/init.json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["protocolVersion"])')

curl -sS -o /dev/null -H 'accept: application/json, text/event-stream' \
    -H "mcp-session-id: $SESSION" -H "mcp-protocol-version: $VERSION" \
    -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' "$BASE/mcp"

mcp() {
    curl -sS -H 'accept: application/json, text/event-stream' -H 'content-type: application/json' \
        -H "mcp-session-id: $SESSION" -H "mcp-protocol-version: $VERSION" -d "$1" "$BASE/mcp"
}

LIST=$(mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | json_of)
COUNT=$(printf '%s' "$LIST" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["result"]["tools"]))')
[ "$COUNT" = 19 ] || { echo "FAIL: tools/list returned $COUNT"; exit 1; }
echo "tools/list: $COUNT"

CALL=$(mcp '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"discord_get_messages","arguments":{"channel_id":"123"}}}' | json_of)
printf '%s' "$CALL" | python3 -c '
import json, sys
result = json.load(sys.stdin)["result"]
assert result["isError"] is False, result
answer = json.loads(result["content"][0]["text"])
assert answer["more"] is None, answer
assert answer["rows"][0]["content"] == "hello from smoke", answer
assert answer["rows"][0]["author"]["username"] == "tester", answer
print("tools/call:", result["content"][0]["text"])
'
echo "smoke: PASS"

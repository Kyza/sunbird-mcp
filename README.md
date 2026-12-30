# sunbird-mcp

Control your own Discord from an agent on the same desktop, without a bot and without a token: a
[Sunbird](https://sunbird.tools) plugin loads the bridge as a native library inside Discord and
serves an MCP endpoint on loopback, and every Discord call goes through Sunbird's own `phoenix` API.

```
MCP client ──Authorization: Bearer <API key>──▶ native bridge (inside Discord)
      ──phoenix.native.call──▶ Sunbird plugin (JS) ──▶ Sunbird `phoenix` API ──▶ Discord
```

Why this shape: the plugin is the only thing that holds raw API keys and can call `phoenix.<path>`;
the native library (`bridge/`) is loaded by the plugin with `phoenix.native.load(url, sha256)`, hosts
the loopback MCP server, and relays each Tool call to the plugin as an Op. There is no separate
bridge process and no plugin-to-bridge secret.

## Read first

- `GLOSSARY.md` — Plugin, Bundle, Bridge, Op, Tool, API key, Verifier, Eval.
- `PROTOCOL.md` — the native ABI and the MCP wire contract.
- `reference/phoenix.d.ts` — Sunbird's plugin API types (v0.8.9) this plugin codes against.

## Build and install

Requirements: Sunbird **v0.8.9 or newer** (the manifest declares `minSunbird: "2026.12.27"`),
Discord running, and Rust/Python/Node for building.

```bash
cargo build --release -p sunbird-mcp          # writes target/release/libsunbird_mcp.so
cd plugin && npm ci && npm run typecheck && npm run build && npm test && cd ..
```

`plugin/build.mjs` hashes the built cdylib and bakes its SHA-256 and URL into the bundle
(`__SUNBIRD_MCP_NATIVE_URL__` defaults to
`https://github.com/sunbird-mcp/sunbird-mcp/releases/latest/download/libsunbird_mcp.so`; override with
`SUNBIRD_MCP_NATIVE_URL`).

Install the bundle in Discord → User Settings → **Sunbird** → custom plugins → *Choose .js files* →
`plugin/sunbird-mcp.js`. Sunbird will ask for permission to run the plugin's native code; accept it.
The manifest declares `hooks files native`.

For local testing without hosting the `.so`, use the helper, which builds both halves and puts the
bridge in Sunbird's native cache under its SHA-256 name (it does not modify the running Sunbird
instance or the live plugins directory):

```bash
./scripts/install-local.sh
# or, with an isolated cache directory:
SUNBIRD_NATIVE_CACHE=/tmp/sunbird-native ./scripts/install-local.sh
```

The equivalent manual step is:

```bash
SHA=$(sha256sum target/release/libsunbird_mcp.so | cut -d' ' -f1)
install -m 600 target/release/libsunbird_mcp.so \
  "$HOME/.local/share/discord-phoenix/sunbird/native/$SHA.so"
```

How Sunbird v0.8.9 loads the bridge (verified against `libphoenix.so` and
`~/.local/share/discord-phoenix/sunbird/`):

- `phoenix.native.load(url, sha256)` requires an `https://` URL and a 64-hex-digit SHA-256. The
  cache lives at `~/.local/share/discord-phoenix/sunbird/native/<sha256>.so` (mode 0600); when a
  copy with that hash exists Sunbird uses it instead of downloading. `native.json` tracks the
  cached/running library names.
- The `native` permission is separate from `hooks`. Sunbird shows its "Allow Native Code" prompt
  the first time a plugin asks to run native code; until the user accepts it `phoenix.native` is
  missing. Sunbird requires the library to export `sunbird_native_init` and calls it on load.
- On a reload Sunbird calls `sunbird_native_unload` (our `stop()`), keeps the library mapped and
  calls `sunbird_native_init` again; loading the same library while it is live unloads it first.
  The plugin starts a fresh server on the same port.

Stop any old standalone `sunbird-mcp` process before loading the plugin: the native server binds
`127.0.0.1:8787`.

## API keys

Every MCP request must send `Authorization: Bearer <key>`.

- Press **Generate API Key** in Sunbird's plugin settings. The plugin generates a named key, copies
  it to the clipboard automatically, and opens a naming dialog. The key is shown **exactly once**:
  close that dialog and it cannot be shown or recovered again.
- The raw key is never written to disk. Only its SHA-256 verifier is persisted — in
  `phoenix.secrets` when the system keychain is available, otherwise in `phoenix.storage` with a
  warning. Renaming a key is allowed at any time inside the **Show API Keys** modal (or in the
  one-time naming dialog) and never changes the key or its verifier.
- **Show API Keys** lists each key's name, creation time and verifier prefix, with **Rename** and
  **Revoke** controls. It never shows or copies a raw key.
- The workflows are stacked floating panels on desktop: Settings → **Show API Keys** → **Generate
  API Key** opens the naming panel on top; closing it returns to the API Keys panel, and closing
  that returns to the Settings modal.
- The native bridge only ever receives SHA-256 verifiers (`{name, verifier}`), never the raw keys.
  It refuses a missing/wrong key with HTTP `401` and `WWW-Authenticate: Bearer`.
- Revoking a key updates the bridge immediately. With no keys, every MCP request is refused.
- The plugin reserves the `sunbird-mcp-` prefix: the mirrored `storage` and `secrets` Tools refuse to
  read or write names starting with it. `eval` still can, by design.

## Point an MCP client at it

```yaml
mcp_servers:
  sunbird:
    url: http://127.0.0.1:8787/mcp
    headers:
      Authorization: Bearer <the API key from Sunbird>
```

The server is bound to `127.0.0.1` only. `GET /health` also requires the key and answers
`{"ok":true,"port":...,"keys":...,"tools":19}`.

MCP has no port discovery: each server binds a port and each client is configured with the URL.
The plugin has a **Bridge Port** setting (number, default `8787`, range `0`–`65535`); changing it
restarts the native bridge. `0` asks the OS for an ephemeral port and works at the bridge level (the
actual URL is returned by `sunbird_mcp_start`, logged, and shown in **Show API Keys**). However, T3
Code and most MCP clients keep a static URL in their config, so after an ephemeral restart or any
port change they get connection refused until their configured URL is updated to the reported
`http://127.0.0.1:<port>/mcp`. That is why the default stays `8787`. If a fixed port is occupied the
log says `could not bind 127.0.0.1:<port>: …`; pick another port (or `0`) and update the clients.

## Tools

One Tool per Sunbird `phoenix` namespace. Multi-method Tools take a `method` field (the exact JS
method name) plus the JS API's named arguments; callbacks/hooks and UI chrome are not mirrored (use
`eval`; `PROTOCOL.md` lists every eval-only member). The full registry, argument validation and
timeouts are in `bridge/src/tools.rs`. `bridge/tests/phoenix_inventory.rs` cross-checks that registry
against `reference/phoenix.d.ts` so new or renamed methods and parameters fail the test suite.

| Tool | Methods |
|---|---|
| `discord` | `authorize`, `me`, `voice`, `request`, `get`, `delete`, `post`, `put`, `patch` |
| `ui` | `root`, `node`, `find`, `findDown`, `dispatch`, `patchProps`, `update(node, props)`, `tree(from?, depth?)` (MCP helper; depth defaults to 4, capped at 10) |
| `messages` | `addLocal`, `updateLocal`, `deleteLocal` |
| `gateway` | `dispatch`, `enqueue` (top-level `phoenix.dispatch` / `phoenix.enqueue`) |
| `commands` | `list` |
| `settings` | `requestRestart`, `cancelRestart` |
| `storage` | `get`, `set`, `delete`, `keys` |
| `secrets` | `get`, `set`, `delete` |
| `stores` | `sql` |
| `themes` | `supported`, `list`, `apply`, `setCss`, `reload`, `quickCss`, `clear`, `openThemesDir`, `params`, `setParam` |
| `spotify` | `keepPlayingInVoice`, `keepActivityWhenIdle`, `freeListenAlong` |
| `fonts` | `supported`, `list`, `set`, `clear` |
| `files` | `saveAs` (desktop Save As; waits for the user) |
| `native` | `load`, `call` |
| `bridge` | `invoke` |
| `log` | `debug`, `info`, `warn`, `error` |
| `phoenix` | `platform` (value), `here`, `randomBytes`, `sleep` |
| `fetch` | `phoenix.fetch(url, init?)` (not a namespace; args `url`, `init`, `response`) |
| `eval` | **Runs arbitrary JS in the plugin with full `phoenix` access — escape hatch** |

Conventions:

- **Bytes**: pass `{"$bytes_base64": "<base64>"}` wherever the JS API takes a `Uint8Array`
  (`discord.request`/`post`/`put`/`patch` bodies, `files.saveAs` data). `init` also accepts
  `body_base64` as a shortcut; when both `body` and `body_base64` are given it is an error.
- **FetchResponse**: `discord.*` HTTP methods and `fetch` answer
  `{"status": number, "ok": boolean, "body": <parsed JSON or text>}` by default. Pass
  `"response": "text"` for the raw text or `"response": "base64"` for
  `{"status", "ok", "bytes_base64"}` (the new `FetchResponse.bytes()`).
- **Uint8Array results** (e.g. `phoenix.randomBytes`) come back as `{"$bytes_base64": "..."}`.
  Functions (Removers/handles) become `true`. `undefined` becomes `null`.
- **Headers**: `init` is Sunbird's `FetchInit`
  `{method?, headers?, body?, body_base64?}`; a multipart upload needs the caller to set
  `Content-Type: multipart/form-data; boundary=...` because Sunbird does not add one for
  `Uint8Array` bodies.
- **Reserved prefix**: `storage`/`secrets` refuse `sunbird-mcp-*`; `eval` can still reach them.
- **Timeouts**: 30 s by default; 60 s for `discord.*` and `fetch`; 120 s for `native.load`; 600 s
  for `discord.authorize` and `files.saveAs`.
- **Multi-account**: Sunbird sends requests as the account in front. There is no account selection
  in this MCP; `phoenix.here()` reports the open channel/guild/user.

The old curated `discord_get_messages` / `discord_send_message` / `discord_react` / … Tools and the
ten switches were removed in 0.4.0. Use `discord` with a path (for example
`{"method":"get","path":"/channels/1/messages?limit=10"}`) or `eval`.

## Setting things without the client UI

Pressing **Edit** on a setting segfaults Sunbird on this Linux build, so use the debug shell
(Settings → Sunbird → Open DevTools) for text rows:

```bash
./scripts/plugin-setting.sh --press generate_key  # generate, copy it, and open the naming dialog
./scripts/plugin-setting.sh --press show_keys     # list keys (Rename / Revoke / Generate)
./scripts/plugin-setting.sh --press restart_bridge
```

## When it stops working

| Symptom | Cause |
|---|---|
| HTTP 401 / `{"error":"unauthorized"}` | missing or wrong `Authorization: Bearer <key>` |
| No tools / connection refused | native bridge did not start: check Sunbird's log for `sunbird-mcp: could not start the native bridge` |
| `phoenix.native is unavailable` | the plugin lacks Sunbird's native permission or you declined the prompt |
| `could not bind 127.0.0.1:8787` | another process (often the old standalone bridge) holds port 8787 |
| Plugin log: `system keychain unavailable` | `phoenix.secrets` rejected; keys were stored in plugin storage instead |
| Plugin log: `native bridge listening on …` | the HTTP server is up and waiting for MCP clients |
| `no Sunbird plugin answered within Ns` | the JS Op loop is not running (plugin unloaded, crashed or still loading) |

## Logs

Every MCP call is logged to Sunbird's own plugin log, visible in Sunbird DevTools (the debug shell's
`GET /logs` at `127.0.0.1:4242`, and the DevTools dashboard):

- every HTTP request to `/mcp` and `/health`: `mcp http <METHOD> <path> -> <status> (<ms> ms)`, with
  refused requests logged as warnings (`mcp http POST /mcp -> 401 unauthorized`);
- every `tools/list`: `mcp tools/list -> 19 tools`;
- every `tools/call`: `mcp tools/call <tool> arguments=<full JSON>` followed by either
  `mcp tools/call <tool> -> ok (<ms> ms): <full result JSON>` or
  `mcp tools/call <tool> -> error (<ms> ms): <error>`;
- plugin-side lines: `sunbird-mcp: op <tool> <op> <path>`, `ok <tool> <n> B`,
  `err <tool>: <short reason>`, and bridge start/stop/API-key update messages.

The bridge is a native library, so it writes through Sunbird's native `Api.log` callback (levels
`0` error, `1` warn, `2` info, `3` debug) as the `sunbird-mcp` plugin. The `Authorization` header and
raw API keys are never logged. Tool arguments and results are logged in full, so DevTools logs do
contain message bodies and any secret passed as a Tool argument.

## Development

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace                         # Rust unit + HTTP acceptance tests
cd plugin && npm run typecheck && npm run build && npm test && cd ..
./scripts/smoke.sh                             # real cdylib through the native ABI, real HTTP
```

`./scripts/smoke.sh` builds the cdylib, loads it with Python `ctypes`, calls
`sunbird_native_init`/`sunbird_mcp_start`, acts as the plugin through `sunbird_mcp_next`/
`sunbird_mcp_result`, and drives `/mcp` with and without an API key.

To inspect the built bundle:

```bash
head -8 plugin/sunbird-mcp.js        # the generated // @ banner
```

`reference/phoenix.d.ts` is Sunbird's plugin API types from
[`sunbird-tools/sunbird`](https://github.com/sunbird-tools/sunbird)
(`crates/runtime/phoenix.d.ts`, v0.8.9, SHA-256
`3d9fc5011d69529342785e8762aad89b8bcd5c62aa8e0028636a91a02d326418`).

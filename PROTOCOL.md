# Wire protocol

Two contracts:

1. **Native ABI** between Sunbird and the native bridge (`bridge/`), loaded by the JS plugin with
   `phoenix.native.load(url, sha256)`.
2. **MCP over HTTP** between MCP clients and the loopback server the native bridge hosts.

Neither side may invent a field the other does not send.

## 1. Native ABI

Sunbird loads the cdylib and calls `sunbird_native_init`; the plugin then calls the other exports
through `phoenix.native.call(libraryId, name, arg)`. The Sunbird `Call` signature is:

```c
void name(const u8 *arg, usize len, void (*reply)(void *slot, const u8 *bytes, usize len), void *slot);
```

Arguments and replies are UTF-8 JSON. Every export replies exactly once.

| Export | Argument | Reply |
|---|---|---|
| `sunbird_native_init` (called by Sunbird) | `*const SunbirdApi` (ignored) | `i32` — `0` |
| `sunbird_native_unload` (called by Sunbird) | — | stops the HTTP server |
| `sunbird_mcp_start` | `{port?: number, keys: [{name?: string, verifier: string}]}` | `{ok: true, port, url, keys}` or `{ok: false, error}` |
| `sunbird_mcp_set_keys` | `{keys: [{name?: string, verifier: string}]}` | `{ok: true, count}` or `{ok: false, error}` |
| `sunbird_mcp_set_user` | `{id, username, global_name?, premium_type}` | `{ok: true, max_message_length}` or `{ok: false, error}` |
| `sunbird_mcp_next` | ignored | one Op `{id, tool, op, args}`, or `null` when none is queued |
| `sunbird_mcp_result` | `{id, ok, value?, error?}` | `{ok: true}` or `{ok: false, error}` |
| `sunbird_mcp_status` | ignored | `{ok: true, running: boolean, port: number \| null, keys: number}` |
| `sunbird_mcp_stop` | ignored | `{ok: true}` |

- `port` defaults to `8787`; the server always binds `127.0.0.1`.
- `verifier` is a lowercase 128-digit hex SHA-512 of the UTF-8 API-key string. The bridge keeps only
  verifiers, never raw keys. `name` is 1–64 characters and defaults to `key-N`.
- `sunbird_mcp_set_user` is called by the plugin after start (and after an account switch).
  `premium_type` is Discord's value: `0` = no Nitro, `1`–`3` = a Nitro tier. The bridge answers
  `max_message_length: 4000` when `premium_type > 0`, otherwise `2000`, and puts the signed-in user
  and that limit in the MCP `initialize` instructions (and `/health`).
- One Op is in flight at a time. The plugin polls `sunbird_mcp_next`, executes it, and reports the
  answer with `sunbird_mcp_result` before polling again. The plugin loop uses `phoenix.sleep(20)` when
  the queue is empty.
- An Op is `{"id": string, "tool": string, "op": "call" | "eval", "args": object}`.
  - `op: "call"`: `args` is `{"path": "<dotted phoenix path>", "args": [positional arguments], "response"?: "text" | "base64"}`.
    The plugin resolves `path` from the `phoenix` global and calls it with `this` bound to the owning
    namespace object. Examples: `"discord.get"`, `"ui.node"`, `"storage.get"`, `"phoenix.here"`,
    `"fetch"`, `"log.info"`.
  - `op: "eval"`: `args` is `{"code": string}`.
- The plugin's answer is `{"id", "ok": true, "value": <JSON>}` or
  `{"id", "ok": false, "error": "<message>"}`.
- `sunbird_native_unload` and `sunbird_mcp_stop` are idempotent; a reload calls `sunbird_native_init`
  again and starts a fresh server on the same port.
- `sunbird_mcp_start` validates the config before replacing a running server. Starting on a
  port already in use replies `{ok: false, error}` and leaves the bridge stopped (`status` reports
  `running: false`). `sunbird_mcp_start` with `port: 0` binds an ephemeral port and returns the
  actual `port` and `url`.
- Every export replies exactly once, including on malformed JSON, invalid UTF-8, a null argument
  pointer and a Rust panic (`{ok: false, error: "the native bridge panicked"}`). A null `reply`
  callback is ignored rather than called.
- There is no `/next`, `/result`, `/switches`, `X-Bridge-Secret` or bridge secret file. The plugin is
  the only holder of the raw API keys; the bridge receives only the verifiers above.

## 2. MCP over HTTP

### Auth

Every request to `/mcp` and `/health` must carry:

```
Authorization: Bearer <API key>
```

The bridge computes SHA-512 of the token and compares it in constant time against every registered
verifier. A missing, empty or unknown key gets:

```
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer
Content-Type: application/json

{"error":"unauthorized"}
```

With no registered keys every request is refused (fail closed). Keys can be replaced at any time with
`sunbird_mcp_set_keys`.

### Endpoints

```
POST /mcp    MCP Streamable HTTP (rmcp, with_json_response(true))
GET  /health → 200 {"ok":true,"port":<u16>,"keys":<usize>,"tools":19,
                     "user": <string|null>, "nitro": <bool|null>,
                     "max_message_length": <2000|4000|null>}
```

Both endpoints are behind the Bearer check and bound to `127.0.0.1` only.

The MCP `initialize` result's `instructions` always states the Discord message limit: once the plugin
reports the user it reads `Signed in as <user>. Discord message limit: 4,000 characters (Nitro).` or
`2,000 characters (no Nitro).`; before that it says `2,000 characters without Nitro, 4,000 with
Nitro` and points at `discord.me()`'s `premium_type`.

### Logging

Every MCP call is mirrored into Sunbird's plugin log (and therefore DevTools) through the native
`Api.log` callback Sunbird passes to `sunbird_native_init`:

- Every HTTP request to `/mcp` or `/health` logs `mcp http <METHOD> <path> -> <status> (<ms> ms) key="<name>"`;
  a refused request logs `mcp http <METHOD> <path> -> 401 unauthorized` as a warning.
- `tools/list` logs `mcp tools/list -> <n> tools`.
- `tools/call` logs `mcp tools/call <tool> arguments=<full arguments JSON>` before execution, then
  `mcp tools/call <tool> -> ok (<ms> ms): <full result JSON>` or
  `mcp tools/call <tool> -> error (<ms> ms): <error>`.
- Native bridge lifecycle logs `mcp bridge listening on http://127.0.0.1:<port>/mcp with <n> key(s)`,
  `mcp bridge API key verifiers replaced: <n> key(s)`, `mcp bridge stop requested`, and
  `mcp bridge unloading`.
- The plugin logs `signed in as <name> (<Nitro|no Nitro>, message limit <n> characters)` after it
  reports the user to the bridge.

Levels use Sunbird's native encoding: `0` error, `1` warn, `2` info, `3` debug. The
`Authorization` header and API keys are never logged. Tool arguments and results are logged in full
by design.

### MCP Tools

One Tool per Sunbird `phoenix` namespace (19 in total). Multi-method Tools take `method` (the exact
JS method name) plus the JS API's named arguments. `bridge/src/tools.rs` is the authority for the
exact method enums, required arguments, validation and timeouts.

| Tool | Methods / shape |
|---|---|
| `discord` | `authorize(options)`, `me()`, `voice(action)`, `request(path, init?)`, `get(path, init?)`, `delete(path, init?)`, `post(path, body?, init?)`, `put(path, body?, init?)`, `patch(path, body?, init?)` — message limit is 2,000 characters without Nitro, 4,000 with Nitro (`discord.me()` returns `premium_type`; `0` = no Nitro) |
| `ui` | `root()`, `node(id)`, `find(match)`, `findDown(root, match, maxDepth?)`, `dispatch(node, event, payload?)`, `patchProps(match, patch, options?)`, `update(node, props)`, `tree(from?, depth?)` (MCP helper built from `ui.root`/`ui.node`; depth defaults to 4 and is capped at 10) |
| `messages` | `addLocal(channelId, content, options?)`, `updateLocal(message)`, `deleteLocal(channelId, id)` |
| `gateway` | `list()` (MCP helper: sorted `Object.keys(phoenix.gateway)` for this build), `dispatch(sig, payload)`, `enqueue(sig, payload)` (the latter two resolve `sig` to `phoenix.gateway[sig]` and call top-level `phoenix.dispatch` / `phoenix.enqueue`; `dispatch` only works inside a gateway hook, `enqueue` works from MCP; `phoenix.gateway` itself only holds hook points and non-enumerable `onSend`) |
| `commands` | `list()` |
| `settings` | `requestRestart()`, `cancelRestart()` |
| `storage` | `get(key)`, `set(key, value)`, `delete(key)`, `keys()` |
| `secrets` | `get(name)`, `set(name, value)`, `delete(name)` |
| `stores` | `sql(query, ...args)` (arguments are the `args` array) |
| `themes` | `supported()`, `list()`, `apply(id)`, `setCss(css)`, `reload()`, `quickCss()`, `clear()`, `openThemesDir()`, `params(id)`, `setParam(id, name, value)` |
| `spotify` | `keepPlayingInVoice()`, `keepActivityWhenIdle()`, `freeListenAlong()` |
| `fonts` | `supported()`, `list()`, `set(fonts)`, `clear()` |
| `files` | `saveAs(suggested, data)` |
| `native` | `load(url, sha256)`, `call(library, name, arg?)` |
| `bridge` | `invoke(moduleId, methodId, args?, body?)` |
| `log` | `debug(...args)`, `info(...args)`, `warn(...args)`, `error(...args)` (arguments are the `args` array) |
| `phoenix` | `platform` (value, not a function), `here()`, `randomBytes(length)`, `sleep(ms)` |
| `fetch` | `phoenix.fetch(url, init?)` — arguments `url`, optional `init`, optional `response` |
| `eval` | `{code}` — evaluates JavaScript with `phoenix` in scope and returns the completion value; expressions and statement lists work, but a top-level `return` is a SyntaxError, so use an IIFE such as `(() => { ...; return value; })()`; escape hatch, bypasses every convention below |

#### Eval-only members

The registry mirrors every JSON-serializable member of the documented namespaces except those
below, which take JS callbacks, register hooks/UI, or drive UI chrome. `eval` reaches all of them.
`bridge/tests/phoenix_inventory.rs` parses `reference/phoenix.d.ts` and fails when a method is
neither mirrored nor listed here, when a mirrored method or parameter is missing from its Tool
schema, or when a listed method disappears from the types.

- `phoenix.on`, `phoenix.hook`, `phoenix.onUnload`, `phoenix.onAccountSwitch`.
- `phoenix.gateway.onSend`, and the `Sig` hook-point properties on `phoenix.gateway`.
- `phoenix.discord.onRequest`, `phoenix.discord.onResponse`.
- `phoenix.messages.onSend`, `phoenix.messages.onEmojiPick`, `phoenix.messages.onStickerPick`.
- `phoenix.commands.register`.
- `phoenix.settings.define`.
- `phoenix.ui` methods other than `root`, `node`, `find`, `findDown`, `dispatch`, `patchProps`,
  `update`: `addHeaderButton`, `addComposerButton`, `addComposerPickerButton`, `addAccountButton`,
  `addMessageAccessory`, `addMemberDecoration`, `addChannelDecoration`,
  `addMessageHeaderDecoration`, `addServerTooltip`, `addServerListButton`, `setFolderIcon`,
  `plainFolderIcons`, `addMessageAction`, `addMenuAction`, `addProfileSection`, `addProfileTab`,
  `choose`, `showSheet`, `openPage`, `showFloatingPanel`, `hide`, `hideCount`, `disableCallIdle`,
  `unlockAvatarViewer`, `unlockStreamQuality`, `collapseChannels`, `stayAfterForward`,
  `addShortcut`, `addGlobalShortcut`, `recordShortcut`, `onEvent`, `onNode`, `holdProps`, `mount`,
  `openSheet`, `notify`, `disableHaptics`, `remapColors`, `importFont`, `setDefaultFont`, `restart`,
  `addUserPanel`, `patchView`, `addSettingsEntry`, `copy`, `windowSize`, `openUrl`, `discordText`,
  `toast`.

#### Bytes

JSON cannot carry `Uint8Array`. Anywhere the JS API expects bytes, pass:

```json
{"$bytes_base64": "<standard base64>"}
```

The plugin decodes these markers recursively before calling `phoenix.<path>`. For `init` objects,
`body_base64` is accepted as a shortcut for `body: {"$bytes_base64": ...}`; `body` and `body_base64`
may not both be present. Sunbird sends a `Uint8Array` body verbatim and does **not** add a
`Content-Type`, so multipart requests must set `Content-Type: multipart/form-data; boundary=...` in
`init.headers`.

#### FetchResponse answers

`discord.*` HTTP methods and `fetch` return a Sunbird `FetchResponse` (`status`, `ok`, `text()`,
`json()`, `bytes()`). The plugin answers:

- default (`response` omitted or `"json"`): `{"status", "ok", "body"}` where `body` is the parsed
  JSON, or the text if it is not JSON, or `null` for an empty body.
- `"response": "text"`: `{"status", "ok", "text"}`.
- `"response": "base64"`: `{"status", "ok", "bytes_base64"}` from `FetchResponse.bytes()`.

A non-2xx Discord or `fetch` response is still a successful Tool result carrying its `status` and
`ok: false`. Only bridge validation errors, plugin throws, timeouts and plugin-reported failures
become MCP Tool errors (`isError: true`).

Other return values are JSON-encoded: `Uint8Array` → `{"$bytes_base64": "..."}`, a function
(Remover/handle) → `true`, `undefined` → `null`.

#### Reserved names

`storage` and `secrets` refuse names beginning with `sunbird-mcp-`. The plugin stores its own key
index under `sunbird-mcp-keys-index` and key values under `sunbird-mcp-key-<slug>`. `eval` can still
reach them by design.

#### Timeouts

| Tool / method | Timeout |
|---|---|
| default | 30 s |
| `discord.*`, `fetch` | 60 s |
| `discord.authorize` | 600 s |
| `files.saveAs` | 600 s |
| `native.load` | 120 s |

When no plugin answer arrives in time the Tool call fails with
`no Sunbird plugin answered within Ns; check that Discord and Sunbird are running and the sunbird-mcp
plugin is enabled`.

## Files on disk

```
~/.local/share/discord-phoenix/sunbird/native/<sha256>.so   Sunbird's cached native library copy
~/.local/share/discord-phoenix/sunbird/plugins/sunbird-mcp.js  the built Bundle, installed by the user
```

Plugin-internal storage (through Sunbird, not a file this repo writes directly):

```
phoenix.storage["sunbird-mcp-keys-index"]   [{name, slug, createdAt}] (no key material)
phoenix.secrets["sunbird-mcp-key-<slug>"]   SHA-512 verifier only, when the system keychain is available
phoenix.storage["sunbird-mcp-key-<slug>"]   fallback SHA-512 verifier only when phoenix.secrets is unavailable
```

Raw API keys are never persisted. `generateKey` returns the raw key once in memory for the clipboard
and the one-time naming dialog; after that the plugin can only verify a presented key. Renaming a key
updates the index `name` only.

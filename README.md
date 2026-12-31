# sunbird-mcp

Control your own Discord from an AI agent on the same desktop — no bot token, no OAuth.
A [Sunbird](https://sunbird.tools) plugin loads a native bridge inside Discord and serves a local MCP server that mirrors Sunbird's `phoenix` JavaScript API.

> **Disclaimer:** This plugin controls your own Discord account and includes an `eval` Tool that runs arbitrary JavaScript. The author is not responsible for any abuse of this plugin.

## Install

Requirements: Sunbird **v0.8.9+** and Discord running.

1. **Install the plugin in Discord** from its HTTPS link: User Settings → **Sunbird** → custom plugins → paste:

   ```text
   https://github.com/Kyza/sunbird-mcp/blob/latest-plugin/sunbird-mcp.js
   ```

   Accept Sunbird's native-code prompt. Sunbird downloads the plugin from the `latest-plugin` branch and then downloads and caches `libsunbird_mcp.so` from the latest release. (The `latest-plugin` branch and release are rebuilt on every push to `trunk` by `.github/workflows/release.yml`.)

2. **Generate an API key**: Sunbird settings → **sunbird-mcp** → **Generate API Key**. The key is copied to your clipboard and shown **once**; type a name and press **Save Key**.

3. **Point your MCP client at it**:

   ```yaml
   mcp_servers:
     sunbird:
       url: http://127.0.0.1:8787/mcp
       headers:
         Authorization: Bearer <API key>
   ```

The bridge listens on `127.0.0.1:8787` by default. Every MCP call is logged in Sunbird's DevTools log.

### AI Agent Install

```text
AI agent install:
1. Ask the user to install the plugin in Discord: User Settings → Sunbird → custom plugins →
   paste https://github.com/Kyza/sunbird-mcp/blob/latest-plugin/sunbird-mcp.js →
   accept the native-code prompt.
2. Ask the user to open Sunbird settings → sunbird-mcp → Generate API Key → name the key →
   Save Key. The key is copied to their clipboard and shown once.
3. Configure your MCP client with url http://127.0.0.1:8787/mcp and header
   Authorization: Bearer <API key>.
4. Check GET /health with that Bearer key returns {"ok":true,...} before using tools.
5. Remove only the API key from the user's clipboard if possible. Do not remove or change
   anything else in the user's clipboard.
```

## How It Works

```mermaid
flowchart LR
  Client["MCP Client<br/>(Hermes, T3 Code, Inspector, ...)"]

  subgraph Discord["Discord · Sunbird plugin"]
    Bridge["<b>Native Bridge</b><br/>127.0.0.1:8787<br/>verifies API keys · queues Ops"]
    Plugin["<b>Sunbird JS Plugin</b><br/>holds API keys · executes Ops"]
    Phoenix["<b>phoenix API</b><br/>discord · ui · storage · ..."]
    DiscordAPI["<b>Discord</b><br/>your signed-in session"]
    Bridge -->|"Op: call / eval"| Plugin
    Plugin --> Phoenix
    Phoenix --> DiscordAPI
  end

  Client -->|"Authorization: Bearer key"| Bridge
  Bridge -->|"MCP JSON-RPC result"| Client
```

1. The **Plugin** generates named API keys and stores only their SHA-512 verifiers.
2. It loads the **Bridge** (a Rust cdylib) with `phoenix.native.load(url, sha256)`.
3. The Bridge authenticates each caller, turns a Tool call into an **Op**, and queues it.
4. The Plugin polls `sunbird_mcp_next`, executes the Op against `phoenix.*`, and posts the result with `sunbird_mcp_result`.
5. On startup (and account switch) the Plugin reports the signed-in user's `premium_type` to the Bridge, so every MCP agent sees whether the account has Nitro and therefore a **2,000** or **4,000** character message limit in the server instructions, `/health`, and the API Keys panel.

```mermaid
sequenceDiagram
    participant C as MCP Client
    participant B as Native Bridge
    participant P as Sunbird Plugin
    participant S as Sunbird phoenix

    C->>B: POST /mcp (Authorization: Bearer key)
    B->>B: SHA-512(key) vs registered verifiers
    alt Missing or wrong key
        B-->>C: 401 Unauthorized
    else Valid key
        B->>B: build Op from Tool registry
        P->>B: sunbird_mcp_next()
        B-->>P: Op {id, tool, op, args}
        P->>S: phoenix.method(...args)
        S-->>P: result
        P->>B: sunbird_mcp_result({id, ok, value})
        B-->>C: MCP JSON-RPC result
    end
```

## API Keys

- **Generate API Key** copies the key to the clipboard and shows it exactly **once** in a naming page.
- Nothing is saved until you press **Save Key**; **Cancel** discards the key.
- Only its SHA-512 verifier is stored — in the system keychain when available, otherwise plugin storage.
- It can never be shown or copied again.
- **Show API Keys** lists key names, creation times and verifier prefixes, with **Rename** and **Revoke** controls. Renaming changes only the label.
- **Bridge Port** (number, default `8787`) sets the loopback port for `/mcp` and `/health`. `0` asks for an ephemeral port, but MCP clients keep a static URL, so they must be updated to the reported URL after each restart.

## Tools

One MCP Tool per Sunbird `phoenix` namespace, plus `eval`. Multi-method Tools take a `method` field plus the JS API's arguments.

For any Discord API action not mirrored as a method, call the `discord` Tool with the endpoint path — see the [Discord API docs](https://docs.discord.com/developers/intro). `eval` runs code with `phoenix` in scope (statements work; wrap `return` in an IIFE) — see the [Sunbird plugin API types](https://github.com/sunbird-tools/sunbird/blob/main/crates/runtime/phoenix.d.ts).

| Tool | What it reaches |
|---|---|
| `discord` | `authorize`, `me`, `voice`, `request`, `get`, `post`, `put`, `patch`, `delete` |
| `ui` | `root`, `node`, `find`, `findDown`, `dispatch`, `patchProps`, `update`, `tree` |
| `messages` | `addLocal`, `updateLocal`, `deleteLocal` |
| `gateway` | `list`, `dispatch`, `enqueue` (`list` returns every dispatch name on this build) |
| `commands` / `settings` | `commands.list`; `settings.requestRestart`, `cancelRestart` |
| `storage` / `secrets` / `stores` | plugin and keychain storage, read-only SQL |
| `themes` / `spotify` / `fonts` | appearance APIs |
| `files` / `native` / `bridge` | file save dialog, native libraries, Android host bridge |
| `log` / `phoenix` / `fetch` | logging, `platform`, `here`, `randomBytes`, `sleep`, external HTTP |
| `eval` | **Escape hatch:** arbitrary JS with full `phoenix` access; top-level `return` needs an IIFE |

Bytes are passed as `{"$bytes_base64": "..."}`. `discord.*` and `fetch` return `{status, ok, body}` by default, or `response: "text" | "base64"`.

## Development

To build and run from source (needs Rust and Node.js):

```bash
./scripts/install-local.sh   # builds libsunbird_mcp.so, caches it, and builds plugin/sunbird-mcp.js
```

The GitHub Actions workflow in `.github/workflows/release.yml` runs on every push to `trunk` (and on manual dispatch): it runs the checks below, builds the bridge and plugin, and publishes both files plus `SHA256SUMS.txt` to the rolling `latest` release.

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd plugin && npm run typecheck && npm run build && npm test && cd ..
./scripts/smoke.sh
```

Tests cover the Rust bridge and HTTP acceptance path (`bridge/tests/acceptance.rs`), drift against Sunbird's `phoenix.d.ts` (`bridge/tests/phoenix_inventory.rs`), the plugin bundle (`plugin/test/plugin.test.mjs`), and the real native ABI (`scripts/native-smoke.py`).

See [PROTOCOL.md](PROTOCOL.md) for the native ABI and wire format, [AGENTS.md](AGENTS.md) for development rules, and [reference/phoenix.d.ts](reference/phoenix.d.ts) for Sunbird's API types.

## License

MIT — see [LICENSE](LICENSE).

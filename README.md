# sunbird-mcp

Control your own Discord from an agent on the same desktop, without a bot and without a token: a
[Sunbird](https://sunbird.tools) plugin holds a connection open to a local MCP server, and every
Discord call goes through the client's own session.

```
Hermes ──MCP (127.0.0.1:8787/mcp)──▶ sunbird-mcp bridge ──HTTP + secret──▶ Sunbird plugin ──▶ Discord
```

Why the split: a Sunbird plugin has no socket API, no timers, and nothing can dial into it, so it cannot host an MCP server. The bridge is the server; the plugin holds the connection open from its side, one request at a time.

## Read first

- `GLOSSARY.md` — Plugin, Bridge, Chain, Op, Tool, Row, Switch.
- `PROTOCOL.md` — the wire contract between the two halves.

## Build and run

```bash
cargo build --release -p sunbird-mcp
./target/release/sunbird-mcp          # --port N to move off 8787
```

First run creates `~/.config/sunbird-mcp/secret` (0600) and prints it once. Start the bridge yourself
each session — it is not a service.

## Install the plugin

1. Discord → User Settings → **Sunbird** → custom plugins → *Choose .js files* → `plugin/sunbird-mcp.js`
   (the built bundle — run `cd plugin && npm run build` first if it is stale).
2. Paste the printed secret into **Bridge secret**, set a **Password**, then press **Unlock**. The
   first Unlock seals every switch and the secret into one encrypted policy blob; from then on the
   password is what opens it. While it is locked nothing is enabled and the chain does not run.
3. Turn on the tools you want. **Every tool is off by default.** The plugin's settings page is the
   authority: the bridge cannot use a tool whose switch is off, and hides it from `tools/list`.
4. If the chain has already stopped (it gives up after three failures), press **Reconnect**.

The policy's PBKDF2 count is 60,000 iterations: a compromise for QuickJS's slow pure-JS crypto, not
a record. It rides in each sealed envelope (capped at 1,000,000), so it can be raised later without
stranding old blobs. To change the password, unlock the policy, type the new one into **New Password**
and press **Change Password**: it re-keys under a fresh salt and re-seals.

Requirements: Discord running under Sunbird/Phoenix with the plugin enabled, and the bridge running.
Nothing else — no bot token, no OAuth, no DevTools.

## Point Hermes at it

```yaml
mcp_servers:
  sunbird:
    url: http://127.0.0.1:8787/mcp
```

Start a new session (or `/reload-mcp`) after flipping a switch, so the tool list is re-read.

## Tools

| Tool | Switch | What it does |
|---|---|---|
| `discord_get_conversations` | `read_channels` | DMs and group DMs |
| `discord_get_channels` | `read_channels` | A server's channels |
| `discord_get_channel` | `read_channels` | One channel whole |
| `discord_get_guilds` | `read_guilds` | Your servers |
| `discord_get_guild` | `read_guilds` | One server whole, with member counts |
| `discord_get_user` | `read_users` | One user whole, plus membership when a guild is given |
| `discord_get_messages` | `read_messages` | A channel's messages |
| `discord_search_messages` | `read_messages` | Search a server |
| `discord_send_message` | `send` | Send a message |
| `discord_reply` | `send` | Reply to a message |
| `discord_edit_message` | `edit` | Edit a message |
| `discord_delete_message` | `delete` | Delete a message |
| `discord_react` | `react` | React with an emoji |
| `discord_mark_read` | `react` | Ack up to a message |
| `discord_set_presence` | `presence` | Status, via the client UI |
| `discord_set_activity` | `presence` | Custom activity, via the client UI |
| `discord_voice_state` | `presence` | Join/leave/mute, via the client UI |
| `discord_eval` | `eval` | **Runs arbitrary JS as you and bypasses every other switch** |

Every switch is off until you turn it on. Plural tools answer compact JSON with a field whitelist; detail
tools answer the entity whole — see `PROTOCOL.md`.

No file uploads: the plugin's request body is JSON or text only.

## Setting things without the client UI

Pressing **Edit** on a setting segfaults Sunbird on this Linux build (the crash record says `code: 11`,
SIGSEGV, in the settings modal — the same GPUI text field every text, number and secret row opens), so
the edit box is off limits. Switch rows and button rows use a different action and are fine.

Set anything through the runtime instead, while the debug shell is up (Settings → Sunbird → Open
DevTools):

```bash
./scripts/plugin-setting.sh password <value>     # the policy password
./scripts/plugin-setting.sh --press unlock        # decrypt the policy with it
./scripts/plugin-setting.sh new_password <value>  # the replacement password
./scripts/plugin-setting.sh --press change_password  # re-key and re-seal under it
./scripts/plugin-setting.sh secret <value>        # the bridge secret (only while unlocked)
./scripts/plugin-setting.sh --on discord_react    # a tool switch on / --off
./scripts/plugin-setting.sh --press reconnect     # the Reconnect button
```

While the policy is locked, switch and secret changes and **Change Password** are refused; unlock it
first.

## When it stops working

| Symptom | Cause |
|---|---|
| Tool call fails with "plugin not connected" | bridge not running, Discord not running, plugin disabled, or wrong secret |
| Plugin log: "locked; enter the password" | the policy is locked; enter the password and press Unlock |
| Plugin log: "unlock refused (wrong-password)" | password does not open this policy (or the blob was damaged); forgot it? press **Reset Policy (Forgets Password)** and set the switches again |
| Plugin log: "rejected the secret (401)" | secret in the plugin ≠ `~/.config/sunbird-mcp/secret`; fix it, press Reconnect |
| Plugin log: "chain stopped after 3 failures" | bridge was down when the chain re-armed; press Reconnect |
| `no UI map entry …` | that client-side tool has not been mapped for your Discord build yet |

## Importing into MCP Inspector

Two files, two different audiences, both in `inspector/`:

| File | What it is |
|---|---|
| `client-config.json` | the `mcpServers` block any MCP client reads — Claude Desktop, Cursor, Cline, VS Code, and Hermes as `mcp_servers` |
| `server.json` | the server's own MCP Registry `server.json` (name / description / version / `remotes[]`), validated against the published 2025-12-11 schema |

In the Inspector: **Servers → Add Servers →** import from a client config or from a registry
`server.json`. The import merges into the Inspector's own catalog, asking overwrite/skip/rename if the
id is taken. To evaluate without touching the catalog:

```bash
npx @modelcontextprotocol/inspector --config inspector/client-config.json
```

No header is needed — `/mcp` is loopback and unauthenticated. Leave protocol era at its default
(`legacy`): the bridge runs a session-based Streamable HTTP server. The Inspector only ever sees the
Tools whose switches are on.

## Logs

The plugin writes one bounded line per direction into Sunbird's own log, prefixed with the plugin name:

```
[sunbird-mcp] sunbird-mcp: chain armed (switches: read_messages,read_users,send)
[sunbird-mcp] sunbird-mcp: op discord_get_user (read_users) http {"method":"GET","path":"/users/…"}
[sunbird-mcp] sunbird-mcp: ok discord_get_user 650 B
[sunbird-mcp] sunbird-mcp: err discord_send_message: tool discord_send_message is switched off … (switch: send)
```

Args are cut at 240 characters, answers show as a byte count, a refused Op warns, and an empty poll (204)
logs nothing. Read them in Settings → Sunbird, or `GET /logs` while DevTools is open; `GET /events` on
the bridge side shows the chain's own traffic. The secret never appears in a log line.

## Development

```bash
# bridge
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
./scripts/smoke.sh                                   # bridge alone, curl

# plugin — TypeScript sources build to the one file Sunbird loads
cd plugin && npm install && npm run typecheck && npm run build && npm test && cd ..
head -8 plugin/sunbird-mcp.js                        # the generated // @ banner

# both halves together
node scripts/e2e.mjs plugin/sunbird-mcp.js           # real bundle ⟷ real bridge, fake phoenix
```

`scripts/e2e.mjs` needs the bridge running; it plays the host's `phoenix` object with canned Discord
responses and drives the bridge over MCP.

`reference/phoenix.d.ts` is Sunbird's plugin API types, copied from
[`sunbird-tools/sunbird`](https://github.com/sunbird-tools/sunbird) (`crates/runtime/phoenix.d.ts`) as
the contract this plugin codes against.

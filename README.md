# sunbird-mcp

Control your own Discord from an agent on the same desktop, without a bot and without a token: a
[Sunbird](https://sunbird.tools) plugin holds a connection open to a local MCP server, and every
Discord call goes through the client's own session.

```
Hermes ──MCP (127.0.0.1:8787/mcp)──▶ sunbird-mcp bridge ──HTTP + secret──▶ Sunbird plugin ──▶ Discord
```

Why the split, and why the plugin cannot be the MCP server itself: [docs/adr/0001](docs/adr/0001-bridge-serves-mcp-plugin-holds-the-chain.md).

## Read first

- `GLOSSARY.md` — Plugin, Bridge, Chain, Op, Tool, Tool switch.
- `PROTOCOL.md` — the wire contract between the two halves.

## Build and run

```bash
cargo build --release -p sunbird-mcp
./target/release/sunbird-mcp          # --port N to move off 8787
```

First run creates `~/.config/sunbird-mcp/secret` (0600) and prints it once. Start the bridge yourself
each session — it is not a service.

## Install the plugin

1. Discord → User Settings → **Sunbird** → custom plugins → *Choose .js files* → `plugin/sunbird-mcp.js`.
2. Paste the printed secret into **Bridge secret**.
3. Turn on the tools you want. **Every tool is off by default.** The plugin's settings page is the
   authority: the bridge cannot use a tool whose switch is off, and hides it from `tools/list`.
4. If the chain has already stopped (it gives up after three failures), press **Reconnect**.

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

| Tool | What it does |
|---|---|
| `discord_list_conversations` | DMs and group DMs |
| `discord_list_guilds` | Your servers |
| `discord_list_channels` | A server's channels |
| `discord_list_members` | A server's members |
| `discord_read_messages` | Read a channel's messages |
| `discord_send_message` | Send a message |
| `discord_reply` | Reply to a message |
| `discord_edit_message` | Edit your message |
| `discord_delete_message` | Delete a message (destructive) |
| `discord_react` | React with an emoji |
| `discord_search_messages` | Search a server |
| `discord_mark_read` | Ack up to a message |
| `discord_set_presence` | Status — via the client UI, needs a `ui.json` entry |
| `discord_set_activity` | Custom activity — same |
| `discord_voice_state` | Join/leave/mute — same |
| `discord_eval` | **Runs arbitrary JS as you and bypasses every other switch** |

No file uploads: the plugin's request body is JSON or text only
([docs/adr/0004](docs/adr/0004-no-file-uploads.md)).

## Setting things without the client UI

Pressing **Edit** on a setting segfaults Sunbird on this Linux build (the crash record says `code: 11`,
SIGSEGV, in the settings modal — the same GPUI text field every text, number and secret row opens), so
the edit box is off limits. Switch rows and button rows use a different action and are fine.

Set anything through the runtime instead, while the debug shell is up (Settings → Sunbird → Open
DevTools):

```bash
./scripts/plugin-setting.sh secret <value>        # the bridge secret
./scripts/plugin-setting.sh --on discord_react    # a tool switch on / --off
./scripts/plugin-setting.sh --press reconnect     # the Reconnect button
```

## When it stops working

| Symptom | Cause |
|---|---|
| Tool call fails with "plugin not connected" | bridge not running, Discord not running, plugin disabled, or wrong secret |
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

## Development

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
node --check plugin/sunbird-mcp.js && node plugin/test.js
./scripts/smoke.sh                                   # bridge alone, curl
node scripts/e2e.mjs plugin/sunbird-mcp.js           # real plugin file ⟷ real bridge, fake phoenix
```

`scripts/e2e.mjs` needs the bridge running; it plays the host's `phoenix` object with canned Discord
responses and drives the bridge over MCP.

`reference/phoenix.d.ts` is Sunbird's plugin API types, copied from
[`sunbird-tools/sunbird`](https://github.com/sunbird-tools/sunbird) (`crates/runtime/phoenix.d.ts`) as
the contract this plugin codes against.

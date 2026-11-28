# Wire protocol

Two directions. Neither side may invent a field the other does not send.

## Plugin → Bridge

All on `http://127.0.0.1:8787` (port overridable). Every request carries
`X-Bridge-Secret: <secret>`; a wrong or missing secret is `401` and the plugin stops retrying.

```
GET  /next?wait=10        → 200 {id, tool, op, args}   |  204 (nothing within `wait` seconds)
POST /result              {id, ok, value?, error?}     → 200 {}
POST /tools               {tools: ["discord_read_messages", ...]} → 200 {}
GET  /health              → 200 {plugin: bool, tools: [...]}
```

`wait` is capped server-side at 10s (Sunbird aborts a stalled request after 15s).

The plugin reports its enabled Tool switches with `POST /tools` when the chain arms and on
every settings change, and repeats the set as `?tools=a,b,c` on each `/next` so the bridge stays
current even after a bridge restart.

## Bridge → Plugin (inside an Op)

`op` is one of:

| op | args | value |
|---|---|---|
| `http` | `{method, path, body?}` | `{status, body}` — `path` is Discord-API-relative, e.g. `/channels/1/messages` |
| `ui.find` | `{match}` | `[nodeId, ...]` |
| `ui.node` | `{id}` | NodeInfo or null |
| `ui.tree` | `{from?, depth?}` | `[{id, kind, accessibilityId, parent, children}, ...]` |
| `ui.dispatch` | `{node, event, payload?}` | `bool` |
| `ui.patchProps` | `{match, patch}` | `bool` |
| `eval` | `{code}` | whatever the code returns, JSON-stringified; promises awaited |

The plugin refuses any Op whose `tool` switch is off, with
`{"error": "tool <name> is switched off in the Sunbird plugin settings"}`. `eval` is itself a Tool
switch; while it is on, every other switch is moot.

## Tools

Each Tool maps to exactly one switch name and one Op. Switched-off Tools are hidden from
`tools/list`.

| Tool | Op | Discord path |
|---|---|---|
| `discord_list_conversations` | http | `GET /users/@me/channels` |
| `discord_list_guilds` | http | `GET /users/@me/guilds` |
| `discord_list_channels` | http | `GET /guilds/{guild_id}/channels` |
| `discord_list_members` | http | `GET /guilds/{guild_id}/members?limit=&after=` |
| `discord_read_messages` | http | `GET /channels/{channel_id}/messages?limit=&before=` |
| `discord_send_message` | http | `POST /channels/{channel_id}/messages` |
| `discord_reply` | http | `POST /channels/{channel_id}/messages` + `message_reference` |
| `discord_edit_message` | http | `PATCH /channels/{channel_id}/messages/{message_id}` |
| `discord_delete_message` | http | `DELETE /channels/{channel_id}/messages/{message_id}` |
| `discord_react` | http | `PUT /channels/{channel_id}/messages/{message_id}/reactions/{emoji}/@me` |
| `discord_search_messages` | http | `GET /guilds/{guild_id}/messages/search?content=&limit=` |
| `discord_mark_read` | http | `POST /channels/{channel_id}/messages/{message_id}/ack` |
| `discord_set_presence` | ui | UI map `presence` |
| `discord_set_activity` | ui | UI map `activity` |
| `discord_voice_state` | ui | UI map `voice` |
| `discord_eval` | eval | — |

A Tool whose UI map entry is missing returns
`{"error": "no UI map entry for <tool>; run the probe and fill ui.json"}` — never a guess.

## UI map (provisional shape)

`ui.json` is filled by the probe, not by hand-waving. Current shape, one entry per client-side Tool:

```json
{ "presence": { "op": "ui.dispatch", "args": { "node": 7, "event": "press" } } }
```

Known gap, to be settled by the probe: the args are fixed, so `discord_voice_state` cannot yet take a
channel id from the model. When the probe shows which node a channel row is, the entry grows argument
substitution (`{{channel_id}}`) and this section is rewritten.

## Files

```
~/.config/sunbird-mcp/secret   0600, generated on first run, printed once
~/.config/sunbird-mcp/ui.json  UI map, absent until the probe fills it
```

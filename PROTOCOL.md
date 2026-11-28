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

### List tools — Rows

One Row per line, fields separated by two spaces, no JSON, ids first. At most 100 Rows; when more
remain, the last line is `… N more (after=<last id>)` and the same Tool takes `after` to continue.

| Tool | Row |
|---|---|
| `discord_list_conversations` | `<channel_id>  dm\|group  <name>` — a group lists up to 4 recipients then `+N` |
| `discord_list_guilds` | `<guild_id>  <name>` |
| `discord_list_channels` | `<channel_id>  <#name\|name>  [voice\|forum\|announcement]` — categories omitted |
| `discord_search_members` | `<user_id>  <username>  [<global name>]` |
| `discord_read_messages` | `<message_id>  <MM-DD HH:MM>  <author>: <content>` |
| `discord_search_messages` | `<channel_id>/<message_id>  <MM-DD HH:MM>  <author>: <content>` |

Message rows end with markers when they apply: `[reply to <id>]` first, then `(edited)`, then
`[+N <filename>]` per attachment. Content is whitespace-collapsed, cut at 300 characters with `…`, and
`<@id>` becomes `@name` when the mention resolves.

### Detail tools — one block

`discord_get_user (user_id, [guild_id])`, `discord_get_guild (guild_id)`, `discord_get_channel
(channel_id)`. First line is the name; the rest is two-space-indented `key: value`, only the keys that
are set:

```
<username> (<global name>)
  id: 000000000000000000
  created: 2016-05-14
  avatar: https://cdn.discordapp.com/avatars/…png
  in <guild>: nick saza, joined 2021-03-02, roles: member, artist
```

`discord_get_guild` adds `members`, `owner`, `created`, `description`. `discord_get_channel` adds `kind`,
`topic`, `slowmode`, `nsfw`, `parent`, `members`. A key the session cannot read is printed as
`(not accessible)`, never as an error.

### Writes — one line

`discord_send_message` and `discord_reply` → `sent <message_id> in <channel_id>`; `discord_edit_message` →
`edited <message_id>`; `discord_delete_message` → `deleted <message_id>`; `discord_react` →
`reacted <emoji> to <message_id>`; `discord_mark_read` → `read up to <message_id>`.

### Errors — one line

`error: <Discord's message> (<code>)`, e.g. `error: Missing Access (50001)`. A Tool that is switched
off, a missing UI map entry, and a non-2xx Discord answer all take this shape.

### UI tools

`discord_set_presence`, `discord_set_activity`, `discord_voice_state` resolve their ids from `ui.json`
and answer `error: no UI map entry for <tool>; run the probe and fill ui.json` when the entry is
missing — never a guess.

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

# Wire protocol

Two directions. Neither side may invent a field the other does not send.

## Plugin → Bridge

All on `http://127.0.0.1:8787` (port overridable). Every request carries
`X-Bridge-Secret: <secret>`; a wrong or missing secret is `401` and the plugin stops retrying.

```
GET  /next?wait=10        → 200 {id, tool, switch, op, args}  |  204 (nothing within `wait` seconds)
POST /result              {id, ok, value?, error?}            → 200 {}
POST /switches            {switches: ["read_messages", ...]}  → 200 {}
GET  /health              → 200 {plugin: bool, switches: [...]}
```

`wait` is capped server-side at 10s (Sunbird aborts a stalled request after 15s).

The plugin reports its enabled switches with `POST /switches` when the chain arms and on every settings
change, and repeats the set as `?switches=a,b,c` on each `/next` so the bridge stays current even after a
bridge restart.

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

The plugin refuses any Op whose `switch` is off, with
`{"error": "tool <name> is switched off in the Sunbird plugin settings (switch: <switch>)"}`. The
Tool→switch map is the bridge's (ADR 0007); the plugin only reads `settings[<switch>]`. The `eval` Op
carries the `eval` switch; while that one is on, every other switch is moot.

## Tools

Each Tool belongs to exactly one switch (the map above) and maps to one Op. Switched-off Tools are
hidden from `tools/list`.

### Switches

The map lives in the bridge; the plugin gates on the name it receives. A switch turned off hides every
Tool it covers.

| Switch | Tools |
|---|---|
| `read_messages` | `discord_get_messages`, `discord_search_messages` |
| `read_channels` | `discord_get_conversations`, `discord_get_channels`, `discord_get_channel` |
| `read_guilds` | `discord_get_guilds`, `discord_get_guild` |
| `read_users` | `discord_get_user`, `discord_search_members` |
| `send` | `discord_send_message`, `discord_reply` |
| `edit` | `discord_edit_message` |
| `delete` | `discord_delete_message` |
| `react` | `discord_react`, `discord_mark_read` |
| `presence` | `discord_set_presence`, `discord_set_activity`, `discord_voice_state` |
| `eval` | `discord_eval` |

### Output — compact JSON, whitelisted

Every answer is JSON. Plural Tools answer an envelope of whitelisted Rows; Detail Tools answer the
entity whole; writes one small object; failures one `{"error": …}`. Enum numbers become words where the number would mean nothing to a
caller; timestamps stay as Discord's RFC3339, untruncated; content is untruncated.

Plural envelope, always the same shape:

```json
{"rows": [ … ], "more": null}
{"rows": [ … ], "more": {"after": "<last row id>", "remaining": 114}}
```

At most 100 Rows per answer. Discord has no cursor for `/users/@me/guilds` or `/users/@me/channels`;
the bridge fetches once and slices from `after`, so the whole list is one API call.

| Tool | Row / object |
|---|---|
| `discord_get_conversations` | `{id, type, name, recipients}` — `type` is `dm` or `group`; `recipients[]` is `{id, username, global_name}` |
| `discord_get_guilds` | `{id, name, owner}` |
| `discord_get_channels` (guild_id) | `{id, name, type, parent}` — `type` is `text`, `voice`, `announcement`, `stage`, `forum` or `media`; categories omitted |
| `discord_get_messages` (channel_id, limit, before) | `{id, author, content, timestamp, edited_timestamp, reply_to, attachments, reactions}` |
| `discord_search_messages` (guild_id, content, limit) | the same object plus `channel_id` |
| `discord_search_members` (guild_id, query, limit) | `{id, username, global_name, nick}` — unverified for user sessions, see ADR 0006 |
| `discord_get_user` (user_id, [guild_id]) | the user object whole; see below |
| `discord_get_guild` (guild_id) | the guild object whole, `?with_counts=true` |
| `discord_get_channel` (channel_id) | the channel object whole |

Detail Tools take no whitelist:

```
discord_get_user    → {"user": <GET /users/{id}>, "member": <member object> | null}
discord_get_guild   → <GET /guilds/{id}?with_counts=true>
discord_get_channel → <GET /channels/{id}>
```

`member` is fetched only when `guild_id` is given, and is `null` when the session may not read it — a
detail call never fails because half of it is forbidden.

Nested shapes, used above:

- `author`: `{id, username, global_name}`
- `reply_to`: `null`, or `{id, author, content}` taken from `referenced_message` — a reply's own
  `content` is empty, so this is where its text lives
- `attachments[]`: `{filename, url, content_type, size}`
- `reactions[]`: `{emoji, count, me}`

### Writes

| Tool | Answer |
|---|---|
| `discord_send_message`, `discord_reply` | `{id, channel_id}` |
| `discord_edit_message` | `{id, edited_timestamp}` |
| `discord_delete_message` | `{deleted: <message_id>}` |
| `discord_react` | `{emoji, message_id}` |
| `discord_mark_read` | `{read_up_to: <message_id>}` |

### Failures

`{"error": "<Discord's message>", "code": <code>}`, e.g. `{"error": "Missing Access", "code": 50001}`.
A switched-off Tool answers
`{"error": "tool <name> is switched off in the Sunbird plugin settings (switch: <switch>)"}` with no
code — the same text the plugin uses when it refuses, so a caller cannot tell which side said no. UI Tools answer `{"error": "no UI map entry for <tool>; run the probe and fill ui.json"}`
when `ui.json` lacks their entry — never a guess.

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

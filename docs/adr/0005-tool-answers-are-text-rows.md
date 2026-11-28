# Tool answers are text Rows, not Discord's JSON

**Status:** proposed — agreed, not yet built

Every Tool used to hand back the raw Discord object, so `discord_list_guilds` cost 78 KB for 145 guilds,
`discord_list_conversations` 153 KB for 214 DMs, and `discord_read_messages` 77 KB for 50 messages —
almost all of it `collectibles`, `nameplate`, `banner_color`, `permission_overwrites` and
`analytics_id`. Tools now answer in Rows (~15× smaller) or in one `key: value` block for a Detail tool,
and the bridge, not the plugin, does the rendering.

**Considered options:** passing Discord JSON through and letting the model ignore the noise (rejected —
the cost is paid on every call, and it invites the model to reason about fields that mean nothing
here); trimming the JSON to a few keys (rejected — same tokens, plus a schema nobody can read).

**Consequences:** the bridge owns every field the model will ever see, so a field Discord adds later is
invisible until it is added here, and fidelity is deliberately lost. Message content is whitespace
collapsed and cut at 300 characters with `…`, because a Row has to stay one line; `<@id>` becomes
`@name` when the mention resolves. Errors are one line too (`error: Missing Access (50001)`), including
the UI tools' unmapped-action message, which used to be a JSON object.

# Plural Tool answers are whitelisted JSON

**Status:** proposed — agreed, not yet built

**Amended by ADR 0008:** this whitelist governs the plural Tools only. `discord_get_user`,
`discord_get_guild` and `discord_get_channel` answer the entity whole, because a caller asking for one
thing by id cannot afford to be missing a field.

**This reverses an earlier decision in this same document's history.** Text Rows were agreed first
(`id  name` lines, ~15× smaller than raw JSON), then dropped: JSON is what a client parses without
guessing, and the bloat was never the format — it was the fields. Every Tool now answers in compact
JSON, projected through a whitelist: the plural Tools carry only ids, names and the kind needed to pick
the next id, the Detail Tools a short readable block of keys.

**Rejected:** raw Discord objects (78 KB for 145 guilds, 153 KB for 214 DMs, 77 KB for 50 messages —
`collectibles`, `nameplate`, `banner_color`, `flags`, `permission_overwrites`, `analytics_id`); text
Rows (the earlier decision, reversed here because it forced the bridge to reinterpret Discord's own
values — timestamps, enums, escaping — and lost fields a caller could have used).

**Consequences:** the bridge owns the whitelist, so a field Discord adds later stays invisible until it
is added here, and a field dropped here cannot be recovered by a caller. Enums are mapped to words where
the number would be meaningless (`type: "voice"`, not `2`); timestamps stay RFC3339 and untruncated;
`content` is untruncated too, with `limit` as the only volume control. Errors are one JSON object,
`{"error": "…", "code": …}`, for the same reason: a client parses them.

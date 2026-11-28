# Detail tools answer the entity whole

**Status:** proposed — agreed, not yet built

`discord_get_user`, `discord_get_guild` and `discord_get_channel` return Discord's object for that one
entity unprojected — no whitelist — because a caller only asks for one thing by id, and losing a field it
then needs costs another call it cannot make. Plural tools keep their whitelists (ADR 0005).

**Consequences:** the opposite trade-off to the plural tools, on purpose: a single user can still carry
`collectibles`, `nameplate` and `display_name_styles`, and a field Discord adds reaches the model with no
code change here. `discord_get_user` wraps: `{"user": <GET /users/{id}>}`, plus `"member": <member
object>` when a `guild_id` was given and the session may read it, else `null`. `discord_get_guild` passes
`?with_counts=true`. Anything the session cannot read is `null`, never an error, so a detail call does
not fail because one half of it is forbidden.

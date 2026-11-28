# List tools return ids and names; Detail tools return one entity

**Status:** proposed — agreed, not yet built

A Row carries only what a caller needs to pick the next id: the id, a name, a kind. Anything deeper —
a member's roles, a channel's slowmode, a guild's member count — is a separate Tool (`discord_get_user`,
`discord_get_guild`, `discord_get_channel`) taking the id a Row just gave. Long lists stop at 100 Rows and
offer `after=<last id>`; Discord has no cursor for `/users/@me/guilds` or `/users/@me/channels`, so the
bridge fetches once and slices — no extra request.

**Consequences:** `discord_list_members` is gone. `GET /guilds/{id}/members` answers `50001 Missing
Access` for a user session — verified on a 90k-member server and on one he owns — so it is replaced by
`discord_search_members (guild_id, query)` hitting `/guilds/{id}/members/search`, which is *unverified*
for user sessions too; if it also answers 50001 the Tool is deleted rather than shipped broken, and a
comment in the code keeps the finding. The member lookup inside `discord_get_user` has the same risk and
degrades to the public profile instead of failing. The plugin's switch list changes with the tool set
(four added, one removed), so the file has to be re-loaded and the new switches start off.

# One verb per job: get_ at any cardinality, search_ for queries, verbs for writes

**Status:** proposed — agreed, not yet built

Tools are named `get_<thing>` whether they answer one entity (`get_user`) or many
(`get_guilds`), `search_<thing>` when a query chooses the results (`search_messages`,
`search_members`), and a plain verb for anything that changes Discord (`send_message`, `react`). The
plural Tools answer with ids and names only; the singular ones return the readable detail, always taking
the id a plural answer just gave.

**Consequences:** `list_members` is gone. `GET /guilds/{id}/members` answers `50001 Missing Access` for
a user session — verified on a 90k-member server and on one he owns — so `search_members` hits
`/guilds/{id}/members/search` instead, which is *unverified* for user sessions: if it also answers
50001 the Tool is deleted with a comment, not shipped broken. `get_user`'s member lookup has the same
risk and degrades to the public profile instead of failing. Plural Tools stop at 100 entries and offer
`after=<last id>`; Discord has no cursor for `/users/@me/guilds` or `/users/@me/channels`, so the bridge
fetches once and slices. Every rename changes the plugin's switch keys, so the file has to be re-loaded
and the new switches start off.

# One switch per data type and per kind of change

**Status:** proposed — agreed, not yet built

Switches started as one per Tool (19 of them), which is a settings page nobody reads. They are now
capability-level: four reads cut by the data they expose (`read_messages`, `read_channels`,
`read_guilds`, `read_users`), then `send`, `edit`, `delete`, `react`, `presence`, `eval`. Ten switches for nineteen Tools — eighteen once ADR 0006's dead `search_members` went.

**Considered options:** one blanket `read` (rejected — it cannot let the messages through while holding
member data back, which is the point of a switch); one per Tool (rejected as above); a coarse
read/write pair (rejected — `delete` is irreversible and must never ride along with `send`).

**Consequences:** the Tool→switch map moves into the bridge and the Op carries the switch name; the
plugin gates on `settings[<switch>]`, so it still enforces (see the amendment in ADR 0003). `react` also
covers `mark_read`, both being benign state on someone else's message; `presence` also covers
`voice_state`, all three being client-UI work. Renaming the keys from Tool names to switch names changes
the plugin's stored settings, so the file is re-loaded and every switch starts off — the safe direction,
but it means flipping them again.

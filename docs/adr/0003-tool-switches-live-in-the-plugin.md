# Tool switches live in the plugin and default to off

**Status:** accepted

**Amended by ADR 0007:** the plugin now checks the switch named in every Op (`settings[<switch>]`) rather
than a switch per Tool, because switches became capability-level and the Tool→switch map lives in the
bridge. The authority did not move: the plugin still refuses, and a forged or stale bridge can only ask
for a switch the user already turned on.

Each Tool is a switch in the plugin's own settings, off until turned on. The plugin checks the switch for the Tool named in every Op it receives and refuses the ones that are off, so the bridge cannot widen its own authority and a stale tool list cannot act. The bridge also hides switched-off Tools from `tools/list`, so the model never sees a door it cannot open; a switch flipped mid-session shows up on the next session or `/reload-mcp`.

**Considered options:** gating only in the bridge (rejected — the bridge then grants itself the session it was given), and shipping everything on by default (rejected — a plugin holding `discord` + `hooks` should start with no powers).

**Consequences:** Eval is itself one of the switches. Because Eval runs arbitrary JavaScript with `phoenix` in scope, turning it on bypasses every other switch — its description says so, and it is the one switch we expect to stay off. The bridge learns the current set from the plugin (its settings' `onChange` reports the enabled Tools, and every Op carries it too), so a hidden Tool reappears after a session reload rather than a plugin restart.

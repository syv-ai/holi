# Automations

Automations run prompts as agent sessions on this machine, on a schedule or in response
to events, in any registered vault while Holi is open. They are part of the Agents view,
not a server-side job queue. The plugin is enabled by default for new vaults and can be
turned off in Settings. The scheduler and its approval records are local to this
machine; the `.holi/schedules/*.local.md` definition never syncs.

## Where to find them

Open **Agents → Automations** in the sidebar, or use ⌘K and search for an automation or
the Automations view. The count on the navigation item is the number currently on. The
list shows each automation's schedule, active or changed state, agent or Holi, and
latest run. Select **New automation** to create one, or open an item to edit it and
inspect its run history.

An automation has a name, prompt, one or more time or event triggers, an agent, and
optional extra permission rules. A Holi can be selected as the runner. Its soul and
memory then become part of the run context. For example, a weekday morning automation
can ask a project Holi to review the current week's project notes and report blockers.

## Approval and execution

Saving with **Active** on requests approval and activation; save with it off to keep a draft.
Turning it on approves the prompt, event
triggers, provider, Holi, model and extra rules on this computer. Changing those
requires approval again. Renaming or changing only the clock does not. Mail and calendar
triggers each require an `account:` identifying a connected Google account. The on/off
state and run history are machine-local. The definition remains in `.holi/schedules/`
when Automations is disabled or turned off.

The scheduler runs only while Holi is open and the plugin is enabled. Time triggers use
the machine's local clock. The editor shows the next run and the machine's GMT offset.
Missed-run handling is configurable; an event batch and a one-off time are retained
until a run starts, rather than discarded because a launch was refused. A run starts
only after the scheduler rechecks its current approval, provider, Holi, account
readiness, and session state. A run that is already live or whose state cannot be
confirmed holds later starts.

The **Allowed without asking** rules add permissions to Claude Code's existing
permissions; they do not replace its native permission prompts or sandbox. For example,
`Edit(Projects/**)` permits edits in that folder without the usual prompt. A
`Bash(holi google read:*)` rule can allow a specific Holi command. Keep rules narrow.
Codex and Pi have provider-specific execution and permission behavior; an automation
cannot make their capabilities equivalent to Claude Code's. Holi does not add a parallel
approval prompt system.

Use **Run now** to request an immediate run. It is still subject to the automation's
saved approval and current readiness checks. Deleting an automation first stops its
unfinished recorded runs; if Holi cannot confirm they stopped, removal is refused and
the definition is kept. See
[ADR 0086](../adr/0086-removing-an-automation-or-a-holi-stops-its-runs.md).

## Related

- [Holis](holis.md) describes the agents an automation can ask to do its work.
- [Agent sessions](agent-sessions.md) covers providers and session review.
- [Settings](settings.md) covers vault and machine plugin enablement.
- [ADR 0054](../adr/0054-a-moment-found-within-a-grace-is-on-time.md),
  [ADR 0057](../adr/0057-one-rule-holds-an-automations-starts-apart.md), and
  [ADR 0062](../adr/0062-what-comes-once-waits-for-its-start.md) cover scheduling.
- [ADR 0086](../adr/0086-removing-an-automation-or-a-holi-stops-its-runs.md) covers safe
  removal.

## Code

- `apps/desktop/src/plugins/automations/main/`: scheduler, store and capabilities
- `apps/desktop/src/plugins/automations/renderer/`: list, editor and run history
- `apps/desktop/src/plugins/automations/info.ts`: default enablement and description

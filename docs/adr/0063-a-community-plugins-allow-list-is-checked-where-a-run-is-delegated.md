# 0063: A community plugin's allow list is checked where a run is delegated

- Status: Proposed
- Date: 2026-12-22

## Context

A community plugin's manifest may declare `agent.allow`: the permission rules its background runs
get without asking, once a person approves delegation
([ADR 0008](0008-community-plugin-agent-delegation.md)). `parsePluginManifest` checks only that
each rule is one line of at most 200 characters. So a manifest with `Edit`, `Bash`,
`Edit(.claude/**)`, `Edit(AGENTS.md)` or `Read,Edit` was approved and its runs started with that
rule, while the same rule in a Holi or a schedule is refused by the shared check of
[ADR 0051](0051-one-shared-check-for-allow-rules.md).

The same parser reads three things besides a manifest being installed: the record of what is
installed on this machine (`installed.json`, where an entry that does not parse is left out of the
list), the pin a vault shares (`.holi/plugins/<id>/manifest.json`, where a pin that does not parse
is skipped) and the manifest of a search result.

Of the three plugins published in `syv-ai/holi-plugins` on 2026-12-22, two declare no `agent` and
one declares an empty list.

## Options considered

- A second check written for manifests. Two readers of one grammar drift apart, which is what
  ADR 0051 was written to end.
- The shared check inside `parsePluginManifest`. It refuses at installation with a reason, but an
  installed plugin with a refused rule would drop out of the installed list and its pin out of the
  vault's list, both without a word, and the files, linked commands and seeded skills of that
  installation would be left with no row to remove them from.
- The shared check where delegation is decided, with the reason shown where a person approves it.

## Decision

`createCommunityAgentDelegation` (`community/main/agent-delegation.ts`) reads the declared rules
with `readAllowList` from `packages/shared/src/run-rules.ts` each time it takes a plugin's snapshot.
Approval, granting, the route a serve process calls and the validation before and after every
launch all read that one snapshot, so none of them has a check of its own.

When a rule is refused:

- the plugin's approval is not approved and carries the shared check's reason as its error;
- granting is refused, so no grant is written;
- the serve process gets no `HOLI_AGENT_URL` or `HOLI_AGENT_TOKEN`;
- a start request on a route that still exists is refused and no run is launched.

This holds for Claude Code, Codex and Pi alike. Pi enforces no rule, but the declaration is what a
person approves, so it is held to the same check.

A run receives the rules as `readAllowList` returns them, trimmed. The approval fingerprint is
still computed over the rules as the manifest wrote them, so a grant for rules that pass stays
valid.

The manifest format is unchanged. A plugin with a refused rule installs, opens its files and shows
its sidebar as before; only delegation is refused.

**What a person sees.** In Settings, Plugins, the row shows "Allow agent…". The dialog lists the
declared rules, shows the reason and has "Allow agent access" disabled. Someone who had approved
such a plugin sees the row go back to "Allow agent…". Their stored grant is no longer honoured: no
route is issued and no run starts. Its record stays in `plugin-agent-consent.json` until the grant
is revoked or replaced. The plugin's author corrects the rule and releases a version, and updating
to it asks for approval again, as any changed manifest does.

## Consequences

The limits of the shared check listed in ADR 0051 apply here unchanged: it is a check on what a
person approves, not what keeps a run off a file.

A plugin author learns of a refused rule in Settings on a development folder, not from a manifest
problem at installation.

The consent dialog is where the reason appears. A row whose rules are refused looks the same in
the list as one that has not been approved yet.

A rule that Codex's own reader refuses at launch and this check takes (`Edit(/journal.md)`,
`Edit(**/task.*.md)`) is still approved here and fails when the run starts on Codex.

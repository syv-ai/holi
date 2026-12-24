# 0063: A community plugin's allow list is checked where a run is delegated

- Status: Proposed; its folder-first write rule and what it says of Codex and Pi are amended by
  [ADR 0073](0073-a-community-plugin-may-write-by-file-type.md)
- Date: 2026-12-22

## Context

A community plugin's manifest may declare `agent.allow`: the permission rules its background runs
get without asking, once a person approves delegation
([ADR 0008](0008-community-plugin-agent-delegation.md)). `parsePluginManifest` checks only that
each rule is one line of at most 200 characters. So a manifest with `Edit`, `Bash`,
`Edit(.claude/**)`, `Edit(AGENTS.md)` or `Read,Edit` could be approved, while the same rule in a
Holi or a schedule is refused by the shared check of
[ADR 0051](0051-one-shared-check-for-allow-rules.md). On Claude Code its runs then started with
that rule. On Codex the job's own reader (`vaultSandbox`, now in
`packages/shared/src/codex-rules.ts`) refused such
a rule when the job started, and Pi is never given the rules.

`parsePluginManifest` is also what reads a manifest everywhere else: the record of what is
installed on this machine (`installed.json`), the pin a vault shares
(`.holi/plugins/<id>/manifest.json`), a search result, the manifest in an installed plugin's
folder each time a server starts or a pin is published, and the release a skill refresh compares
a pin with. An installed entry that does not parse is left out of the list, and the next write to
`installed.json` saves the list without it. A pin that does not parse is skipped.

Of the three plugins published in `syv-ai/holi-plugins` on 2026-12-22, two declare no `agent` and
one declares an empty list.

## Options considered

- A second check written for manifests. Two readers of one grammar drift apart, which is what
  ADR 0051 was written to end.
- The shared check inside `parsePluginManifest`. It refuses at installation with a reason, but an
  installed plugin with a refused rule would drop out of the installed list without a word and be
  erased from `installed.json` at the next write, its pin would drop out of the vault's list, and
  the files, linked commands and seeded skills of that installation would be left with no row to
  remove them from.
- A write rule shaped for plugins. The shared write rule begins with a folder's name, which suits
  the owner of one vault. A plugin's author writes for every vault and would scope by file type
  or by one file. That is a change to the shared rule and is not made here; what it costs a
  plugin is under Consequences.
- The shared check where delegation is decided, with the refusal shown on the plugin's row and
  the reason where a person approves it.

## Decision

`createCommunityAgentDelegation` (`community/main/agent-delegation.ts`) reads the declared rules
with `readAllowList` from `packages/shared/src/run-rules.ts` each time it takes a plugin's snapshot.
Approval, granting, the route a serve process calls and the validation before and after every
launch all read that one snapshot, so none of them has a check of its own.

When a rule is refused:

- the plugin's approval is not approved, is marked `refused`, has no token and carries the shared
  check's reason as its error;
- granting is refused, so no grant is written;
- the serve process gets no `HOLI_AGENT_URL` or `HOLI_AGENT_TOKEN`;
- a start request on a route that still exists is refused and no run is launched;
- a grant stored for those rules is not honoured, and reconciling the vault's plugins removes it
  from `plugin-agent-consent.json`. Reconciling happens when the vault opens, when its pins or
  plugin settings change and before a serve process is given its environment. A stored grant of a
  plugin that is merely not running is kept, as before.

This holds for Claude Code, Codex and Pi alike. Pi enforces no rule, but the declaration is what a
person approves, so it is held to the same check.

A run receives the rules as `readAllowList` returns them, trimmed. The approval fingerprint is
still computed over the rules as the manifest wrote them, so a grant for rules that pass stays
valid.

The manifest format is unchanged. A plugin with a refused rule installs, opens its files and shows
its sidebar as before; only delegation is refused.

**What a person sees.** In Settings, Plugins, the plugin's row says that Holi refuses its agent
rules and that its background runs do not start until the plugin is updated. The row's button
reads "Allow agent…", also for someone who had approved the plugin before. The dialog lists the
declared rules, shows the check's reason in an alert, shows no approval reference and has "Allow
agent access" disabled. The plugin's author corrects the rule and releases a version, and updating
to it asks for approval again, as any changed manifest does.

## Consequences

The limits of the shared check listed in ADR 0051 apply here unchanged: it is a check on what a
person approves, not what keeps a run off a file.

A plugin author learns of a refused rule in Settings on a development folder, not from a manifest
problem at installation.

**The write rule is folder-first.** `Edit(*.meeting)`, `Edit(**/*.deck)` and `Edit(Digest.md)` are
refused: a plugin cannot ask to write its own file type wherever it lies, nor one file by a bare
name. `Edit(/Digest.md)` and `Edit(digests/**)` are taken.

**Codex takes less than this check does.** A Codex job starts only with read tools (`Read`, `Glob`,
`Grep`, `LS`) and write rules of the form `Edit(folder/**)` on a folder that is not hidden. Every
shell rule, every other tool and write rules such as `Edit(/Digest.md)`, `Edit(digests/*.md)` and
`Edit(**/task.*.md)` are approved here and then make the job fail when it starts on Codex.

A person who approved a plugin whose rules are now refused loses that approval for good: the
stored grant is removed, so if a later version of the check takes the same rules they are asked
again.

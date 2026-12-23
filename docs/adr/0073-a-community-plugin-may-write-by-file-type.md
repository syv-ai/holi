# 0073: A community plugin may write by file type

- Status: Proposed
- Date: 2026-12-23

## Context

The shared check of [ADR 0051](0051-one-shared-check-for-allow-rules.md) is folder-first: a write
rule begins with the name of a folder. That suits a vault's owner, who knows its folders. A
community plugin's rules are written once for every vault, and a plugin is scoped by the files it
opens, not by where a vault keeps them.
[ADR 0063](0063-a-community-plugins-allow-list-is-checked-where-a-run-is-delegated.md) put a
plugin's `agent.allow` through that check and named the cost: a plugin could not ask to write its
own file type. The owner decided that a plugin may declare such a rule, as `Edit(**/*.meeting)`,
and that folder-first stays the rule for a vault's own Holis and automations.

What this relies on, from <https://code.claude.com/docs/en/permissions>, read 2026-12-23:

- "Bare filenames follow gitignore semantics and match at any depth." The page says `Read(*.env)`
  blocks "every file whose name ends in `.env` at any depth", though its table of patterns gives
  the same rule as the current directory's files only.
- "A pattern that matches a directory also matches the files under it."
- "Rules are evaluated in order: deny, then ask, then allow", and "An allow rule can't carve an
  exception out of a deny rule."
- A `Write`, `NotebookEdit` or `MultiEdit` rule with a path is accepted and never matched.

So `Edit(**/*.meeting)` reaches a file of that type inside `.claude/` and `.holi/`, and everything
in a folder named so: a skill at `<vault>/.claude/skills/x.meeting/SKILL.md` too. Since `*` matches
an empty name, `Edit(**/*.env)` reaches `.env` and `Edit(**/*.git)` the whole `.git` folder.

Each agent does something else with such a rule. Claude Code enforces it. A Codex job's sandbox
takes named folders only, so the job refused the rule when it started, after a person had approved
it, as it did `Edit(/Digest.md)` and every shell rule. Pi is not given the rules at all.

## Options considered

- Take the shape for every `allow` list. The owner decided against it.
- Take only the types the plugin's own `opens` names. It ties the rule to what the plugin is for,
  but it is no safety limit, since a plugin may open any type, and it refuses a plugin that
  writes one type from another.
- Refuse dangerous types by name and leave it there. No list of types covers a folder that ends in
  a harmless one inside `.claude/`.
- Take any type and rely on the denied paths alone. Notes, settings and programs that are not in a
  hidden folder would stay in reach.
- On Codex, make the folders that hold the type today writable, or the whole vault. Both let a run
  write more than was approved.
- On Pi, take the rule beside the existing warning, as other write rules are taken.

## Decision

**What counts as a rule by file type.** `readPluginAllowList` (`packages/shared/src/plugin-rules.ts`)
reads a plugin's list. It is the shared check with one more shape for write rules: `Edit(**/*.ext)`
or `Edit(*.ext)`, where `ext` is ASCII letters and digits. Both spellings are read as every folder of the vault.
Refused:

- a wildcard, a class or a brace list in the type, no type, or several dots
  (`Edit(**/*.meeting.json)`): one rule names one type, and a second type is a second rule;
- the same shape after `/`, `./` or anything else, or with anything after it;
- the shape on `Write`, `MultiEdit` or `NotebookEdit`, which Claude Code never matches, so a
  person would approve a rule that does nothing;
- a closed type, in any letter case: notes and instructions (`md`, `mdx`), settings (`json`,
  `yaml`, `toml` and others), programs and pages that run (`js`, `sh`, `py`, `html`, `app` and
  others), and the names of hidden files and folders (`env`, `git`, `claude`, `holi` and others).
  The list is `CLOSED_TYPES`.

**`**/*.md` is refused.** Every note in a vault has that type, and so do `AGENTS.md`, skills and
memory, which tell later runs what to do. A plugin that writes markdown names its folder.

A type inside a folder (`Edit(digests/**/*.md)`) is folder-first and taken as before, and so is a
file name in every folder (`Edit(**/task.*.md)`), except one that names a `.local.` file.

**A run that reaches every folder is denied what it must not write.** When a rule in the list
begins with a wildcard, `pluginRunDeny` gives the run on Claude Code deny rules for every name that
begins with a dot, `*.local.*`, and the instruction files of `AGENT_INSTRUCTION_NAMES`. A deny rule
wins over an allow rule, so these stay closed inside a folder that carries the type as well. The
delegation adds them to every launch; the plugin has no say in it. A list of folder rules gets none.

**A rule the configured agent cannot start with is refused at approval.** `readPluginAllowList`
takes the provider. On Codex it asks `vaultSandbox`, the function the job itself uses, now in
`packages/shared/src/codex-rules.ts`, so a file type, `Edit(/Digest.md)` and a shell rule are all
refused before a person can approve them. On Pi a rule by file type is refused, because Pi keeps no
run to it. The refusal is the one ADR 0063 describes: no grant, no route, no run, and a stored
grant for those rules is removed. The reason names the rule and says that Claude Code can start a
run with it. Nothing is widened to make a rule fit.

**What a person sees.** The approval dialog lists each rule as written. Under a rule by file type
it says that a run may create and change every file of that type without asking, in any folder, and
everything in a folder whose name ends so, and which files the rule does not reach.

**One-line text holds nothing unseen.** The shared rule check and the manifest's one-line fields
use `isWholeIdentifier`, the rule of
[ADR 0056](0056-a-name-reaches-a-run-as-a-quoted-identifier.md), so a line separator, a direction
mark or a zero-width character is refused in both. Before, both looked for control characters only.

## Consequences

`CLOSED_TYPES` is a list and will miss types. What it misses is still named in the dialog, and
hidden, local and instruction files are closed by the deny rules, not by the list.

The deny rules are stricter than asking: a run with such a rule cannot write a hidden, local or
instruction file with Claude Code's file tools even if a person would have said yes. A folder rule
in the same list that names a `.local.` file is approved and then denied. The deny rules cover the
file tools and the shell commands Claude Code reads paths from. A shell rule the plugin also
declares can start a program that writes anywhere, as ADR 0051 says. They have not been tried
against a real Claude Code, nor has its matching of letter case.

Types are compared by name. A folder of the vault that ends in the type is written into as a whole.

A plugin with a file-type rule cannot delegate on Codex or Pi. On Pi this is uneven: a folder rule
is still taken there with the warning that Pi limits nothing, as
[ADR 0008](0008-community-plugin-agent-delegation.md) decided. A plugin on Codex that was approved
with a shell rule or a single-file rule now reads as refused, where its runs failed before.

A rule or a manifest line that holds an emoji joined with a zero-width joiner, or a private-use
character, is refused. A Holi or schedule with such a rule reads as invalid. An installed plugin
with such a line no longer parses, and ADR 0063 describes what that costs. None of the three
plugins published on 2026-12-23 has one.

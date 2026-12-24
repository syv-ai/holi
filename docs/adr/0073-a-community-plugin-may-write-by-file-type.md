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

What this relies on, from <https://code.claude.com/docs/en/permissions>, read 2026-12-23 and
2026-12-24:

- "Bare filenames follow gitignore semantics and match at any depth." The page says `Read(*.env)`
  blocks "every file whose name ends in `.env` at any depth", though its table of patterns gives
  the same rule as the current directory's files only.
- "`path` or `./path`" is a "Path relative to current directory", and a `/path` pattern from "CLI
  flags or session rules" resolves to "`<primary working directory>/path`". A bare name blocks files
  "at or under a directory the rule anchors at, such as the current directory. On Claude Code
  v2.1.325 or later, anchors include the directory you started in and each additional directory".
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

**What counts as a rule by file type.** `readPluginAllowList`
(`packages/shared/src/plugin-rules.ts`) reads a plugin's list. It is the shared check with one more
shape for write rules: `Edit(**/*.ext)` or `Edit(*.ext)`, where `ext` is ASCII letters and digits.
Both spellings are read as every folder of the vault. Refused:

- a wildcard, a class or a brace list in the type, no type, or several dots
  (`Edit(**/*.meeting.json)`): one rule names one type, and a second type is a second rule;
- the same shape after `/`, `./` or anything else, or with anything after it;
- a closed type, in any letter case: notes and instructions (`md`, `txt`, `skill`), settings and
  keys (`json`, `yaml`, `pem`), programs, source code and pages (`js`, `sh`, `py`, `html`, `app`),
  build files (`gradle`, `mk`), shortcuts (`url`, `lnk`), Office files with macros (`docm`), and the
  names of hidden files and folders (`env`, `git`, `claude`, `holi`). The list is `CLOSED_TYPES`.

**Nothing between a type and a whole name.** For a plugin, a write rule that reaches every folder is
one open type or one whole file name, `Edit(**/journal.md)`. A part of a name with a wildcard
(`Edit(**/a*.md)`, `Edit(**/task.*.md)`) is refused: a list with one such rule for each letter
covers nearly every note in the vault. A whole name cannot be hidden, a `.local.` or secret file, or
an agent instruction file. Any rule for every folder is refused on `Write`, `MultiEdit` and
`NotebookEdit`, which Claude Code never matches, so a person would approve a rule that does nothing.
Holis and automations still take the partial names, as ADR 0051 says.

`everyFolderWrite` decides whether a rule reaches every folder. The check above, the deny rules, the
refusals on Codex and Pi and the reach the dialog states all ask it.

**`**/*.md` is refused.** Every note in a vault has that type, and so do `AGENTS.md`, skills and
memory, which tell later runs what to do. A plugin that writes markdown names its folder.

A type inside a folder (`Edit(digests/**/*.md)`) is folder-first and taken as before.

**A run that reaches every folder is denied what it must not write.** These deny rules are the
boundary around the files that instruct agents, git and Holi; `CLOSED_TYPES` is a second layer in
front of them. When a rule in the list reaches every folder, `pluginRunDeny` gives the run on Claude
Code deny rules for every name that begins with a dot, `*.local.*`, and the instruction files of
`AGENT_INSTRUCTION_NAMES`. A deny rule wins over an allow rule, so these stay closed inside a folder
that carries the type as well. The delegation adds them to every launch; the plugin has no say in
it. A list of folder rules gets none. Each is sent twice, as `Edit(**/.*)` for the current directory
and as `Edit(/**/.*)` for the primary working directory, which is the vault, so a run that works in
a subfolder is still covered on versions before 2.1.325. In what the delegation hands on
(`DelegatedRun`), a run on Claude Code cannot be written without its deny rules.

**A rule the configured agent cannot start with is refused at approval.** `readPluginAllowList`
takes the provider. On Codex and Pi a rule that reaches every folder is refused, because neither
keeps a run to it. On Codex it also asks `vaultSandbox`, the function the job itself uses, now in
`packages/shared/src/codex-rules.ts`, so `Edit(/Digest.md)` and a shell rule are
refused before a person can approve them. The refusal is the one ADR 0063 describes: no grant, no
route and no run. A stored grant is removed when the rules are refused on every agent. When only the
configured agent refuses them it is kept, unused, and counts again when the vault goes back to the
agent it was given for. A plugin whose agent access is in use when the agent changes loses its
grant, as after any change of agent. The reason names the rule and says that Claude Code can start a
run with it. Nothing is widened to make a rule fit.

**What a person sees.** The approval dialog lists each rule as written. Under a rule that reaches
every folder it says that a run may create and change every file of that type, or of that name,
without asking, in any folder, and everything in a folder so named, and which files the rule does
not reach. When the manifest declares types the plugin opens (`opens`, `folder.suffix`) and the
rule's type is not one of them, the dialog says so.

**A rule is one line, in reading order.** The shared check refuses a rule that holds a control
character, a line or paragraph separator, or a bidirectional embedding, override or isolate control
(U+202A to U+202E, U+2066 to U+2069): `breaksOrReordersText`. Before, it refused control characters
only. Joiners, non-joiners and the marks U+200E and U+200F are taken, because Persian, Hebrew,
Arabic and emoji folder names hold them
([ADR 0066](0066-a-document-sent-to-a-holi-is-a-file-in-the-vault.md) calls such names ordinary). This
holds for Holis, automations and plugins.

The manifest's own parser is unchanged, because an installed plugin that no longer parses is erased
from `installed.json` (ADR 0063). Its sidebar label, check hint and command summaries are
cleaned by `shownIdentifier` where main hands them out, and the dialog does the same with a rule the
check refuses for such a character.

## Consequences

`CLOSED_TYPES` is a list and will miss types. What it misses is still named in the dialog, and
hidden, local and instruction files are closed by the deny rules, not by the list. A whole name is
not held against the list: `Edit(**/run.sh)` is taken, with its reach in the dialog.

The deny rules are stricter than asking: a run with such a rule cannot write a hidden, local or
instruction file with Claude Code's file tools even if a person would have said yes. A folder rule
in the same list that names a `.local.` file is approved and then denied. The deny rules cover the
file tools and the shell commands Claude Code reads paths from. A shell rule the plugin also
declares can start a program that writes anywhere, as ADR 0051 says. They have not been tried
against a real Claude Code, nor has its matching of letter case.

Types are compared by name. A folder of the vault that ends in the type is written into as a whole,
whatever the files in it are: scripts, a `package.json`, or the `HEAD`, `config` and `objects/` of a
bare git repository, whose `config` can name a command that runs when someone uses git in there.

A plugin with a rule for every folder cannot delegate on Codex or Pi. On Pi this is uneven: a folder
rule is still taken there with the warning that Pi limits nothing, as
[ADR 0008](0008-community-plugin-agent-delegation.md) decided. A plugin on Codex that was approved with a
shell rule or a single-file rule now reads as refused, where its runs failed before.

A plugin with a partial name such as `Edit(**/task.*.md)` was approvable before and is refused now.
Its author names the folder, the type or the whole file.

A Holi, schedule or plugin rule that holds a bidirectional control or a line separator, taken
before, now reads as refused. A rule may still hold characters that draw nothing, such as a
zero-width space. Cleaning a label with `shownIdentifier` also takes out joiners, so a joined emoji
in a plugin's label is drawn as its parts and a Persian label loses its non-joiners.

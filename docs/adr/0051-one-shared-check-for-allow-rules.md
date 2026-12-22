# 0051: A Holi's and a schedule's allow list is checked by one shared rule

- Status: Proposed
- Date: 2026-12-22

## Context

A Holi and a schedule each carry an `allow` list: the permission rules their runs get without
asking. Those runs read mail, the web and files other people wrote, so a rule that lets a run
write `AGENTS.md`, `.claude/` or `.holi/` lets it be talked into changing what every later run is
told. The intent was that `allow` names the folders a run writes.

The code did not hold that. A Holi's check refused a bare `Edit`, `Write` and `Edit(**)` and
nothing else: `Edit(/**)`, `Edit(**/*.*)`, `NotebookEdit`, `Bash`, `Bash(*)`, `Edit(.claude/**)`,
`Edit(AGENTS.md)` and an item holding two rules (`Read,Edit`) were all taken. A schedule's `allow`
had no check at all.

What this relies on, from <https://code.claude.com/docs/en/permissions>, read 2026-12-22:

- "Permission rules follow the format `Tool` or `Tool(specifier)`." A bare tool name matches every
  use, and "`Bash(*)` is equivalent to `Bash`".
- "`Edit` rules apply to all built-in tools that edit files." A rule on `Write`, `NotebookEdit` or
  `MultiEdit` with a path other than `*` is accepted and never matched: "use `Edit(docs/**)` in
  place of `Write(docs/**)`".
- A path is read as a gitignore pattern. `//path` is absolute, `~/path` is under the home folder,
  `/path` is relative to the settings source, which for a rule given on the command line is the
  working directory, and `path` or `./path` is "relative to current directory".
- "Bare filenames follow gitignore semantics and match at any depth."
- "Allow rules accept tool-name globs only after a literal `mcp__<server>__` prefix".

From <https://code.claude.com/docs/en/tools-reference>: "When Monitor runs a command, it uses the
same permission rules as Bash".

`claude --help` describes `--allowedTools` as a "Comma or space-separated list of tool names" with
the example `"Bash(git *) Edit"`. Holi passes each item as its own argument. How Claude Code splits
one argument that holds parentheses, commas or spaces is not documented and has not been tried.
The pages also do not say whether paths or tool names are matched by letter case.

## Options considered

- A longer list of refused spellings. It is what failed: the patterns that can match a protected
  path are unbounded.
- Guessing whether a wildcard could match a protected name, or keeping a list of the names that
  protected folders hold (`memory`, `settings`, `skills`). Nobody can predict the verdict, and the
  list is never complete.
- One function with a rule a person can hold in their head: a write rule begins with a folder's
  name.

## Decision

`readAllowList` and `runRuleError` (`packages/shared/src/run-rules.ts`) read `allow` for both
`parseHoliFile` and `parseScheduleFile`, and so for everything that creates, edits or runs either
file. The Holi wizard calls `runRuleError` on each rule as it is added.

**One rule per item.** An item is a tool name, or a tool name and one specifier in balanced
parentheses that ends the item. A line break, text after the closing parenthesis, or a bare item
that is not a tool's name (it holds a space or a comma, say) is refused. An MCP tool glob is taken
after a literal server name. A rule is at most 1000 characters.

**A write rule** (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) has one of two shapes:

- it begins with a folder's name, written without wildcards, and goes on: `Edit(tilbud/**)`,
  `Edit(tilbud/*.md)`, `Edit(kunder/*/tilbud.md)`. A leading `/` or `./` is allowed, and with a
  leading `/` a single name is enough (`Edit(/journal.md)`), since that form is anchored at the
  vault;
- or it is `**/` and one file name that begins with a literal character and holds a dot:
  `Edit(**/task.*.md)`, `Edit(**/journal.md)`. The demo seed and the task skill's examples use
  this shape.

In either shape it is refused when:

- its path leaves the vault (`~`, `~/…`, `//…`) or holds a backslash, which a gitignore pattern
  reads as an escape;
- a segment begins with a dot, `..` included;
- a segment is the name of an instruction file, in any letter case: `AGENTS.md`, `CLAUDE.md`,
  `AGENTS.override.md`, `CLAUDE.local.md`. This is `AGENT_INSTRUCTION_NAMES` in `path-safety.ts`,
  the list `isSharedContentPath` reads, which gained the last two names here.

A rule of the first shape cannot name the vault's own `.claude/`, `.holi/` or `.git/`, nor its
root `AGENTS.md`.

The cost: a bare name (`Edit(journal.md)`, `Edit(inbox)`), which matches in every folder, and a
pattern that begins with a wildcard (`Edit(*/x/**)`, `Edit(kunde-*/noter/**)`) are refused. The
person names the folder, writes `/journal.md` for the one at the top of the vault, or writes
`**/journal.md`.

**A shell rule** (`Bash`, `PowerShell`, `Monitor`) is refused when it is bare or its specifier is
empty or begins with `*` or `:`. Nothing else about a shell rule is read.

**A write or shell tool in another letter case** (`edit(tilbud/**)`) is refused with the right
spelling. Codex's sandbox reads the same list of write tools (`RUN_WRITE_TOOLS`).

Every other tool is taken as written.

**Existing files.** A Holi or schedule holding a refused rule reads as `invalid` with the reason
and does not run until the rule is corrected and the file approved again. Its approval record is
kept, and the way the approval fingerprint is computed is unchanged. An automation that names
such a Holi turns invalid with it, and once the Holi is corrected the automation reads as changed
and must be turned on again, because the Holi's approval text is part of the automation's
fingerprint. Cron moments and trigger events that pass while a file is invalid are not run later.
The correction is made by hand in the file: the editor opens an invalid schedule as an empty
draft, and an invalid Holi shows an empty list of permissions.

Counted on the reviewer's machine against this rule: 6 files with an `allow` list, 18 rules, none
refused. A file with a bare `Edit`, `Write` or `Bash` would be.

## Consequences

This is a check on what a person writes and approves. It tells them early, and keeps an approval
dialog from showing a rule that plainly names the agent's own files. It is not what keeps a run
off those files, and it does not stop:

- **A folder grant covers everything under the folder.** `Edit(tilbud/**)` matches
  `tilbud/AGENTS.md`, `tilbud/CLAUDE.md`, `tilbud/.claude/settings.json` and `tilbud/.mcp.json`. So
  do `Edit(tilbud/*/settings.json)` and `Edit(tilbud/?claude/**)`.
- **The `**/` shape matches in hidden folders too.** `Edit(**/settings.json)` reaches
  `.claude/settings.json`, `Edit(**/SKILL.md)` a skill, `Edit(**/task.*.md)` a file under
  `.holi/memory/`, and `Edit(**/A*.md)` can match `AGENTS.md`.
- **A lookalike name.** `Edit(tilbud/AGENTſ.md)`, with a long s, is taken, and may open the real
  file on a disk that folds letter case.
- **Shell rules.** `Bash(python:*)` names a program that can write any file, and `Bash(p*)` many
  programs. Holi does not try to tell a safe command from an unsafe one.
- **Other tools.** MCP file tools, whatever `Agent` or `Task` lets a run start, and `Skill(x)`,
  which approves a skill whose own `allowed-tools` and hooks this check does not read.
- **`Write(...)`, `MultiEdit(...)` and `NotebookEdit(...)` path rules**, which Claude Code never
  matches. They are checked as `Edit` is.
- **Pi**, which enforces no `allow` rule at all.
- **Codex**, which reads the same rules with its own pattern (`vaultSandbox`,
  `agent/main/host/jobs.ts`) and refuses at launch some that this check takes: `Edit(/tilbud/**)`,
  `Edit(tilbud/*.md)`, `Edit(**/task.*.md)`. That was so before this change.
- **How Claude Code splits an item.** If it does not count parentheses as this check does,
  `Bash(echo $(date) Edit x)` could be read as more than one rule. Untried.
- **A change of directory inside a run.** A relative rule is "relative to current directory";
  whether it follows a `cd` is untried.
- **Letter case** in how Claude Code matches a path or a tool name. Untried.

Claude Code's own protected paths are a separate mechanism this check does not rely on. What
protects these files when a run starts is held in
[#1448](https://github.com/syv-ai/holi/issues/1448).

A community plugin's manifest `agent.allow` is not read by this check.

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
- "`Edit` rules apply to all built-in tools that edit files." A path rule on `Write`,
  `NotebookEdit` or `MultiEdit` is accepted and never matched: "use `Edit(docs/**)` in place of
  `Write(docs/**)`".
- A path is read as a gitignore pattern. `//path` is absolute, `~/path` is under the home folder.
  "Bare filenames follow gitignore semantics and match at any depth."
- "When Monitor runs a command, it uses the same permission rules as Bash".
- "Allow rules accept tool-name globs only after a literal `mcp__<server>__` prefix".

`claude --help` describes `--allowedTools` as a "Comma or space-separated list of tool names" with
the example `"Bash(git *) Edit"`. Holi passes each item as its own argument. How Claude Code splits
one argument that holds parentheses, commas or spaces is not documented and has not been tried.
The pages also do not say whether paths or tool names are matched by letter case.

## Options considered

- A longer list of refused spellings. It is what failed: the patterns that can match a protected
  path are unbounded.
- Guessing whether a wildcard could match a protected name (`Edit(tilbud/a*)` could match
  `agents.md`). It refuses ordinary rules for a reason their author cannot see, and protects
  nothing a longer pattern does not walk around.
- Requiring every write rule to begin with a literal folder. Simple, and what Codex's sandbox
  demands, but it refuses `Edit(**/task.*.md)`, which people's files hold today.
- One function that refuses only what it can be certain of, and says which reason applied.

## Decision

`runRuleError` (`packages/shared/src/run-rules.ts`) reads each item of `allow` for both
`parseHoliFile` and `parseScheduleFile`, and so for everything that creates, edits or runs either
file. The Holi wizard calls it on each rule as it is added.

**One rule per item.** An item is a tool name, or a tool name and one specifier in balanced
parentheses that ends the item. Anything after the closing parenthesis, a line break, or a bare
item with a space or comma is refused. An MCP tool glob is taken after a literal server name.

**A write rule** (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) is refused when:

- it has no path;
- its path leaves the vault (`~`, `//`, a `..` segment) or holds a backslash, which a gitignore
  pattern reads as an escape;
- a segment begins with a dot, written plainly or as the first choice of a bracket or brace;
- a segment is the name of an instruction file (`AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`), in
  any folder;
- the pattern floats, and a segment is a name a protected folder holds. A pattern floats when it
  is a single segment, which matches at any depth, or when its first segment begins with a
  wildcard. The names are the root files of the agent surface, `AGENTS.override.md`, the folders
  under `.holi/` that runs read (`memory`, `schedules`, `holis`, `state`, `settings`) and what
  Claude Code reads under `.claude/` (`skills`, `hooks`, `commands`, `agents`, `rules`, its two
  settings files). So `Edit(memory)` and `Edit(**/memory/**)` are refused alike, and
  `Edit(noter/memory/**)` is taken;
- no segment begins with a literal character (`Edit(**)`, `Edit(**/*.md)`).

Names are compared as written but without regard to letter case, since the disks Holi runs on
mostly ignore it. Instruction file names come from the list `isSharedContentPath` reads, and the
surface files and folders from the lists `isAgentSurfacePath` reads (`path-safety.ts`).

**A shell rule** (`Bash`, `PowerShell`, `Monitor`) is refused when it is bare or its specifier is
empty or begins with `*` or `:`. Nothing else about a shell rule is read.

**A write or shell tool in another letter case** (`edit(tilbud/**)`) is refused with the right
spelling. Codex's sandbox reads the same list of write tools (`RUN_WRITE_TOOLS`) and already
refused it at launch.

Every other tool is taken as written.

**Existing files.** A Holi or schedule holding a refused rule reads as `invalid` with the reason
and does not run until the rule is corrected and the file approved again. Its approval record is
kept, and the approval fingerprint is unchanged, so no other file is turned off. On the
reviewer's machine no Holi or schedule turns invalid (18 rules in 6 files, all taken); a file with
a bare `Edit`, `Write` or `Bash` would.

## Consequences

This is a check on what a person writes and approves. It tells them early, and keeps an approval
dialog from showing a rule that plainly writes the agent's own files. It is not what keeps a run
off those files, and it does not stop:

- **Patterns with a literal segment that still reach a protected path.** `Edit(*/workflows/**)`
  reaches `.github/workflows/`, `Edit(*/plugins/**)` reaches `.holi/plugins/`, `Edit(**/SKILL.md)`
  a skill, and a bare `Edit(inbox)` a folder of that name anywhere.
- **Shell rules.** `Bash(python:*)` names a program that can write any file. Holi does not try to
  tell a safe command from an unsafe one.
- **MCP file tools** and whatever `Agent` or `Task` lets a run start: taken as written.
- **`Write(...)`, `MultiEdit(...)` and `NotebookEdit(...)` path rules**, which Claude Code never
  matches. They are checked as `Edit` is and pre-approve nothing there; on Codex they name a
  writable folder.
- **Pi**, which enforces no `allow` rule at all.
- **How Claude Code splits an item.** If it does not count parentheses as this check does,
  `Bash(echo $(date) Edit x)` could be read as more than one rule. Untried.
- **Letter case** in how Claude Code matches a path. Untried.

What protects those files when a run starts is a separate question, held in
[#1448](https://github.com/syv-ai/holi/issues/1448).

A community plugin's manifest `agent.allow` is not read by this check.

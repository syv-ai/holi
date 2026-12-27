# 0051: A Holi's and a schedule's allow list is checked by one shared rule

- Status: Superseded for `**/` names by [ADR 0103](0103-literal-names.md) and for nested
  parentheses by [ADR 0104](0104-no-nested-allow-rules.md)
- Date: 2026-12-22

## Context

A Holi and a schedule each carry an `allow` list: the permission rules their runs get without
asking. Those runs read mail, the web and files other people wrote, so a rule that lets a run
write `AGENTS.md`, `.claude/` or `.holi/` lets it be talked into changing what every later run is
told. The intent was that `allow` names the folders a run writes.

The code did not hold that. A Holi's check refused a bare `Edit`, `Write` or `MultiEdit` and the
same with an empty or all-wildcard path (`Edit()`, `Edit(*)`, `Edit(**)`, `Edit(**/*)`), and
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
- Folder-first only, with no `**/<file>` shape. It gives one guarantee without exceptions, but
  `Edit(**/task.*.md)` is how the demo seed and the archived task skill (on
  `origin/feat/agents-holis-automations`) let a run write task files wherever they live, and a
  vault keeps those in many folders. The shape stays, with what it reaches named below.
- One function with a rule a person can hold in their head: a write rule begins with a folder's
  name.

## Decision

`readAllowList` and `runRuleError` (`packages/shared/src/run-rules.ts`) read `allow` for both
`parseHoliFile` and `parseScheduleFile`, and so for everything that creates, edits or runs either
file. The Holi wizard calls `runRuleError` on each rule as it is added.

**One rule per item.** An item is a tool name, or a tool name and one specifier in balanced
parentheses that ends the item. A line break, another control character or a character that reorders
text ([ADR 0073](0073-a-community-plugin-may-write-by-file-type.md)), text after the closing
parenthesis, or a bare item that is not a tool's name (it holds a space or a comma, say) is refused.
An MCP tool glob is taken after a literal server name. A rule is at most 1000 characters.

**A write rule** (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) has one of two shapes:

- it begins with a folder's name, written without wildcards, and goes on: `Edit(tilbud/**)`,
  `Edit(tilbud/*.md)`, `Edit(kunder/*/tilbud.md)`. With one leading `/` a single name is enough
  (`Edit(/journal.md)`), since that form is anchored at the vault. One leading `./` is read as no
  prefix at all: Claude Code documents both `path` and `./path` as relative to the current
  directory;
- or it is `**/` and one file name that begins with a letter or a digit and holds a dot:
  `Edit(**/task.*.md)`, `Edit(**/journal.md)`.

In either shape it is refused when:

- its path leaves the vault (`~`, `//…`, a drive letter) or holds a backslash, which a gitignore
  pattern reads as an escape;
- a step of the path is empty or `.` (a doubled or trailing `/`), or is `..`. The rule is passed
  on as written, so the check takes no path it had to tidy first;
- a segment begins with a dot;
- a segment is the name of an instruction file: `AGENTS.md`, `CLAUDE.md`, `AGENTS.override.md`,
  `CLAUDE.local.md`. Names are compared after folding letter case the way a case-folding disk
  does, so a long s counts as an s. This is `AGENT_INSTRUCTION_NAMES` in `path-safety.ts`;
- a segment joins `**` to other text. A gitignore pattern gives `**` its meaning only as a whole
  segment, and this is what two paths written into one item look like
  (`Edit(tilbud/**, noter/**)`).

A rule of the first shape cannot name the vault's own `.claude/`, `.holi/` or `.git/`, nor its
root `AGENTS.md`.

**A shell rule** (`Bash`, `PowerShell`, `Monitor`) is refused when it is bare or its specifier is
empty or begins with `*` or `:`. Nothing else about a shell rule is read.

**A write or shell tool in another letter case** (`edit(tilbud/**)`) is refused with the right
spelling. Codex's sandbox reads the same list of write tools (`RUN_WRITE_TOOLS`).

Every other tool is taken as written.

**What it costs.** Ordinary rules that are now refused, and what to write instead:

- `Edit(journal.md)`, `Edit(inbox)`: a bare name matches in every folder. Write
  `Edit(/journal.md)` or `Edit(inbox/**)`.
- `Edit(*/x/**)`, `Edit(kunde-*/noter/**)`: the first folder is written out in full.
- `Edit(**/*.md)`, which main took: name the folders, `Edit(noter/**/*.md)`.
- `Edit(**/README)`, `Edit(**/Makefile)`: after `**/` a name needs a dot. Name the folder.
- `Edit(**/arkiv/**)`: after `**/` comes one file name. Name the folder above `arkiv`.
- `Edit(.github/**)` and any other hidden path: no rule for it; the run asks.
- A bare `Bash`: name the command, `Bash(git log:*)`.

The `Edit(/journal.md)` and `Edit(**/journal.md)` forms are ones Codex's own reader refuses at
launch, as it did before this change.

**Instruction files elsewhere.** `AGENT_INSTRUCTION_NAMES` is also the list `isSharedContentPath`
reads, and it gained `AGENTS.override.md` and `CLAUDE.local.md` here. So in any folder and letter
case those two are no longer something a vault app may write, the app command and "Create vault
app" are not offered for such a document, the MDX upgrade does not move it, and a Codex job's
copy-back leaves it out.

**Existing files.** A Holi or schedule holding a refused rule reads as `invalid` with the reason
and does not run until the rule is corrected and the file approved again. Its approval record is
kept, and the way the approval fingerprint is computed is unchanged. An automation that names
such a Holi turns invalid with it, and once the Holi is corrected the automation reads as changed
and must be turned on again, because the Holi's approval text is part of the automation's
fingerprint. A cron moment or trigger event that passes while a file is invalid is not run later
when the rule is corrected to something else and the file turned on again; if the file goes back
to exactly its approved text, the next tick runs the moment it missed. The correction is made by
hand in the file: the editor opens an invalid schedule as an empty draft, and an invalid Holi
shows an empty list of permissions.

Counted on the reviewer's machine against this rule: 6 files with an `allow` list, 18 rules, none
refused. A file with a bare `Edit`, `Write` or `Bash` would be.

## Consequences

This is a check on what a person writes and approves. It tells them early when a rule does not
begin with a folder, names a hidden path or names an instruction file outright. It is not what
keeps a run off those files, and it does not stop:

- **A folder grant covers everything under the folder.** `Edit(tilbud/**)` matches
  `<vault>/tilbud/AGENTS.md`, `<vault>/tilbud/CLAUDE.md`, `<vault>/tilbud/.claude/settings.json` and `<vault>/tilbud/.mcp.json`. So
  do `Edit(tilbud/*/settings.json)` and `Edit(tilbud/?claude/**)`.
- **The `**/` shape matches in hidden folders too.** `Edit(**/settings.json)` reaches
  `.claude/settings.json`, `Edit(**/SKILL.md)` a skill, `Edit(**/task.*.md)` a file under
  `.holi/memory/`, and `Edit(**/A*.md)` can match `AGENTS.md`. It also matches a folder of that
  name and everything in it: `Edit(**/journal.md)` covers `.claude/rules/journal.md` and
  `.claude/skills/journal.md/SKILL.md`.
- **A wildcard beside an instruction file's name**, `Edit(tilbud/AGENTS.md*)` or
  `Edit(**/AGENTS.md*)`, and a second path after a comma where no `**` is joined to it,
  `Edit(tilbud/*.md, .claude/**)`. An approval dialog still shows these as written.
- **Shell rules.** `Bash(python:*)` names a program that can write any file, and `Bash(p*)` many
  programs. Holi does not try to tell a safe command from an unsafe one.
- **Other tools.** MCP file tools, whatever `Agent` or `Task` lets a run start, and `Skill(x)`,
  which approves a skill whose own `allowed-tools` and hooks this check does not read.
- **`Write(...)`, `MultiEdit(...)` and `NotebookEdit(...)` path rules**, which Claude Code never
  matches. They are checked as `Edit` is.
- **Pi**, which enforces no `allow` rule at all.
- **Codex**, which reads the same rules with its own pattern (`vaultSandbox`,
  `packages/shared/src/codex-rules.ts`) and refuses at launch some that this check takes:
  `Edit(/tilbud/**)`, `Edit(tilbud/*.md)`, `Edit(**/task.*.md)`. That was so before this change.
- **How Claude Code splits an item.** If it does not count parentheses as this check does,
  `Bash(echo $(date) Edit x)` could be read as more than one rule. Untried.
- **A change of directory inside a run.** A relative rule is "relative to current directory";
  whether it follows a `cd` is untried.
- **Letter case** in how Claude Code matches a path or a tool name. Untried.

Claude Code's own protected paths are a separate mechanism this check does not rely on. What
protects these files when a run starts is
[ADR 0085](0085-a-background-run-asks-before-it-writes-what-steers-agents.md).

A community plugin's manifest `agent.allow` is read by this check where a run is delegated, not
where the manifest is parsed: see
[ADR 0063](0063-a-community-plugins-allow-list-is-checked-where-a-run-is-delegated.md). It may also
name a file type, and may not name a part of a file name in every folder: see
[ADR 0073](0073-a-community-plugin-may-write-by-file-type.md).

# 0051: An unattended run cannot write the agent surface

- Status: Proposed
- Date: 2026-12-22

## Context

A Holi's run and an automation's run start without a person watching. Both read mail, the web and
files other people wrote, so a run that can write `AGENTS.md`, `.claude/`, memory, a Holi or a
schedule can be talked into changing what every later run is told. A person's approval covers one
file's prompt or soul and its `allow` list, not the rest of the vault. The intent was that `allow`
names the folders a run writes.

The code did not hold that line. A Holi's rule check refused a bare `Edit`, `Write` and `Edit(**)`
and nothing else: `Edit(/**)`, `Edit(**/*.*)`, `NotebookEdit`, `Bash`, `Bash(*)`, `Edit(.claude/**)`,
`Edit(AGENTS.md)` and an item holding two rules (`Read,Edit`) were all taken. A schedule's `allow`
had no check at all. Nothing at launch kept a run off the agent surface, so the rule rested on
recognising every spelling of a path pattern, which no list can do: `Edit(**/task.*.md)`, which the
seeded skill recommends for task files, also matches `.holi/memory/task.x.md`.

What Claude Code documents, and what this decision relies on
(<https://code.claude.com/docs/en/permissions>, read 2026-12-22):

- A rule is `Tool` or `Tool(specifier)`. A bare tool name matches every use; `Bash(*)` is the same
  as `Bash`.
- "Rules are evaluated in order: deny, then ask, then allow", and "an allow rule can't carve an
  exception out of a deny rule".
- "`Edit` rules apply to all built-in tools that edit files", so one `Edit(path)` deny covers
  Write and NotebookEdit.
- Path patterns are read as gitignore patterns. `//path` is absolute, `~/path` is under the home
  folder, `/path` is under the working directory for a rule given as a CLI flag, and `path` or
  `./path` is relative to the working directory. A deny pattern without a leading slash matches at
  any depth.
- A deny rule also applies when the file a path resolves to matches, so a symlink to a denied file
  is denied.
- "Read and Edit deny rules apply to Claude's built-in file tools." A Bash command can still
  change a denied file. Bash patterns that constrain arguments are called fragile, and a Bash rule
  "isn't a security boundary".

`claude --help` describes `--allowedTools` as a "comma or space-separated list". The permissions
page does not say how one argument holding `Read,Edit` is read, and it was not tried against a real
session.

## Options considered

- A longer list of refused spellings in the rule check. It is what failed: the patterns that cover
  a protected path are unbounded.
- Require every write rule to begin with a literal folder (`Edit(tilbud/**)` only). Simple, and
  what Codex's sandbox already demands, but it refuses `Edit(**/task.*.md)`, which the seeded
  skill tells the agent to write and which people's files hold today.
- A required `deny` argument on `agent.launch` for every caller. The capability is also the door
  for runs a person starts on a document, which may edit a skill when asked, and the renderer calls
  it; the question is only about runs nobody watches.
- Hooks (`PreToolUse`) that inspect each write. That is a second permission system beside Claude
  Code's own, which already has deny rules.
- A fixed deny list at launch, from the one definition of the agent surface, plus a grammar that
  refuses what can be recognised with certainty.

## Decision

**At launch.** Every Holi run and automation run starts through one function in main,
`launchUnattendedRun` (`main/unattended-run.ts`, reached through `plugin-api`). On Claude Code it
always passes `RUN_DENY_RULES` as `--disallowedTools`: one `Edit(...)` rule for each file in
`AGENT_SURFACE_FILES` and each folder in `AGENT_SURFACE_DIRS` (`packages/shared/src/path-safety.ts`),
the same lists `isAgentSurfacePath` reads. The deny is not an argument, so a caller cannot leave it
out or pass an empty one. Its two callers are the Holis plugin (`holis/main/index.ts`, a document
sent to a Holi) and the automations plugin (`automations/main/index.ts`, a scheduled or triggered
run, with or without a Holi); each passes the run's name, prompt, provider, model, `allow` and
system prompt, and nothing about the deny.

The deny patterns carry no leading slash, so by Claude Code's reading they hold at any depth: a
run cannot write a `CLAUDE.md` or a `.claude/` folder inside a folder it may otherwise write. The
cost is that a run cannot write a note that happens to be named `AGENTS.md`, `CLAUDE.md`,
`MEMORY.md` or `USER.local.md` anywhere in the vault.

A Holi's own memory is not affected: `holi holis remember` and its sibling verbs are Bash commands
that main carries out (`holis/main/memory.ts`), not edits by the run.

**At parse.** One function, `runRuleError` (`packages/shared/src/run-rules.ts`), reads each item of
`allow` for both `parseHoliFile` and `parseScheduleFile`, and so for `holis.create`, `holis.update`
and `schedules.save`, which call those parsers. The Holi wizard calls it on each rule as it is
added. It refuses:

- An item that is not exactly one rule shaped `Tool` or `Tool(specifier)` with balanced
  parentheses. `Read,Edit` and `Read Edit` are refused whatever Claude Code would make of them.
- For `Edit`, `Write`, `MultiEdit` and `NotebookEdit`, in any letter case: a rule with no path; a path under `~`, an
  absolute `//` path or one with a `..` segment; a pattern in which no segment begins with a
  literal character (`Edit(**)`, `Edit(/**)`, `Edit(**/*.md)`, `Edit(.*/**)`); and a pattern whose
  literal leading folders or file name lie on the agent surface, compared without regard to case
  (`Edit(AGENTS.md)`, `Edit(.claude/skills/**)`, `Edit(.holi/**)`).
- For `Bash` and `PowerShell`: the bare tool and a specifier that does not begin with a literal
  character (`Bash(*)`, `Bash(:*)`, `Bash(* --version)`).

`Edit(tilbud/**)`, `Edit(journal.md)` and `Edit(**/task.*.md)` are still taken. The parse check is
what a person is told early and what keeps an approval dialog from showing a rule that means
"anywhere". It is not the protection of the agent surface: the deny at launch is.

**Files that already exist.** A Holi or schedule holding a rule that is now refused reads as
`invalid` with the reason, as any file that does not parse does. It cannot be approved, turned on,
sent work or run, and a schedule's clock passes it by. Its approval record is kept. The approval
fingerprint is unchanged, so every other approved Holi and schedule stays approved. Correcting the
rule changes `allow`, which is part of the fingerprint, so the corrected file asks for approval
again.

## Consequences

- **Shell rules are not read.** `Bash(python:*)`, `Bash(sh -c:*)`, `Bash(tee:*)` and any other
  rule that names a program able to write files pass the parse check, and a Bash command is not
  stopped by an `Edit` deny. Holi does not try to tell a safe command from an unsafe one. For
  these the defence is the approval dialog, which shows every rule before the first run and again
  after any change, and Claude Code's own handling of shell commands.
- **Codex.** A run on Codex is a job whose sandbox writes only the folders its `allow` names
  (`vaultSandbox`, `agent/main/host/jobs.ts`). That function already refuses a write rule that is
  not a literal `folder/**`, any folder with a segment beginning with a dot, a path under `~` and
  every `Bash` rule but the Holi run verbs. The surface files sit at the vault root and its folders
  begin with a dot, so no writable folder can hold them. Codex gets no deny list because it has
  nothing to add. A rule the parse check takes and Codex cannot express (`Edit(**/task.*.md)`,
  `Edit(journal.md)`) still refuses the run at launch, as before.
- **Pi.** Pi enforces neither `allow` nor the deny: `launchUnattendedRun` passes it neither, and a
  Pi run has the person's normal filesystem permissions. The approval dialog already says so.
  Nothing here protects the agent surface on Pi.
- **Not verified against a running Claude Code.** That `--disallowedTools` beats `--allowedTools`
  given on the same command line follows from the documented order and was not tried; nor was the
  any-depth match of a deny pattern, or how a case-insensitive disk treats `Edit(.Claude/**)`.
- The user-level `~/.claude/` is outside the vault and outside the deny list. The parse check
  refuses a write rule that names it; a shell rule could still reach it.
- `.holi/settings/` is not on the agent surface, so a run allowed `Edit(.holi/settings/**)` may
  write it. Whether settings belong on the surface is a separate question.
- A third plugin that starts unattended runs must use `launchUnattendedRun`. Nothing stops one
  from calling `agent.launch` directly.

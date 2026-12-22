# 0051: An unattended run cannot write the agent surface

- Status: Proposed
- Date: 2026-12-22

## Context

A Holi's run, an automation's run, a meeting's scribe and a community plugin's delegated run start
without a person watching. They read mail, the web, transcripts and files other people wrote, so a
run that can write `AGENTS.md`, `.claude/`, memory, a Holi or a schedule can be talked into
changing what every later run is told. A person's approval covers one file's prompt or soul and
its `allow` list, not the rest of the vault. The intent was that `allow` names the folders a run
writes.

The code did not hold that line. A Holi's rule check refused a bare `Edit`, `Write` and `Edit(**)`
and nothing else: `Edit(/**)`, `Edit(**/*.*)`, `NotebookEdit`, `Bash`, `Bash(*)`, `Edit(.claude/**)`,
`Edit(AGENTS.md)` and an item holding two rules (`Read,Edit`) were all taken. A schedule's `allow`
had no check at all. Nothing at launch kept a run off the agent surface, so the rule rested on
recognising every spelling of a path pattern, which no list can do: `Edit(**/task.*.md)`, which the
seeded skill recommends for task files, also matches `.holi/memory/task.x.md`.

What Claude Code documents, and what this decision relies on. Quoted from
<https://code.claude.com/docs/en/permissions> and
<https://code.claude.com/docs/en/cli-reference>, read 2026-12-22:

- "Permission rules follow the format `Tool` or `Tool(specifier)`." A bare tool name matches every
  use, and "`Bash(*)` is equivalent to `Bash`".
- "Rules are evaluated in order: deny, then ask, then allow. The first match in that order
  determines the outcome", and "an allow rule can't carve an exception out of a deny rule".
- "`Edit` rules apply to all built-in tools that edit files."
- A path is read as a gitignore pattern. `//path` is absolute, `~/path` is under the home folder,
  `path` or `./path` is "relative to current directory", and `/path` is "relative to the settings
  source", which for "CLI flags or session rules" is `<primary working directory>/path`.
- Depth. "Bare filenames follow gitignore semantics and match at any depth". "A relative pattern
  with one directory before `/**`, such as `src/**`, matches deeper in a deny or ask rule than in
  an allow rule": in a deny, "at any depth under the current directory". "Every other pattern shape
  matches at the same depth in every rule type: `Edit(/src/**)` and `Edit(src/components/**)`
  match only at their anchored location".
- A deny rule applies "when either the requested path or the file it resolves to matches. A
  symlink that points to a denied file is itself denied."
- "Read and Edit deny rules apply to Claude's built-in file tools." "In Bash, some commands can
  still read or change a denied file."
- "To match every tool from an MCP server, write `mcp__<server>__*`", and an unanchored allow glob
  such as `*` or `mcp__*` is skipped.
- `--disallowedTools` is described as "Deny rules", and its example passes each rule as its own
  argument. `claude --help` on this machine describes both flags as a "Comma or space-separated
  list of tool names". Neither says how one argument holding `Read,Edit` is read.
- "Some calls still aren't pre-approved, such as writes to protected paths". The list of protected
  paths is on <https://code.claude.com/docs/en/permission-modes>; it was read through a summary,
  not verbatim, and names `.git`, `.claude`, `.mcp.json` and shell startup files among others,
  with writes to them prompted in the default mode whatever `allow` says. Holi passes a run no
  permission mode. This works in the decision's favour and nothing here depends on it.

The pages do not say whether paths or tool names are matched by letter case, whether a relative
pattern follows a change of directory, whether an `Edit` deny reaches an MCP server's tools, or
whether a subagent inherits a deny.

What Codex and Pi read from a project was taken from their documentation through a summary, not
verbatim: Codex reads `AGENTS.override.md` before `AGENTS.md` in each folder from the project root
down, and a trusted project's `.codex/`; Pi reads a trusted project's `.pi/` and `.agents/skills/`.
Holi itself writes `.codex/hooks.json` into a vault (`agent/main/codex/hook-config.ts`).

## Options considered

- A longer list of refused spellings in the rule check. It is what failed: the patterns that cover
  a protected path are unbounded.
- Require every write rule to begin with a literal folder (`Edit(tilbud/**)` only). Simple, and
  what Codex's sandbox already demands, but it refuses `Edit(**/task.*.md)`, which the seeded
  skill tells the agent to write and which people's files hold today.
- One launch function in core main that both plugins call and that adds the deny. It put the agent
  plugin's capability names and provider branching in core, against
  [ADR 0013](0013-plugin-capability-seams.md), it let a caller's own `deny` argument replace the
  list, and a plugin that called `agent.launch` directly got no deny.
- A `deny` argument each caller fills in. A caller can pass an empty one or forget.
- Hooks (`PreToolUse`) that inspect each write. That is a second permission system beside Claude
  Code's own, which already has deny rules.
- Widening the app-wide agent surface (`AGENT_SURFACE_FILES`, `isAgentSurfacePath`) to everything
  a run must not write. That definition also decides what a vault app may read, what search and
  the asset and page schemes serve, which notes take comments and which files show frontmatter
  rows, so a wider list changes all of those.
- The agent adds a fixed deny itself when its caller states that the run is unattended, plus a
  grammar that refuses what can be recognised with certainty.

## Decision

**The caller states it, the agent enforces it.** `agent.launch` and `agent.job` refuse a call that
does not carry `unattended`, true or false. Both reach Claude Code through one function,
`sessions.launch` (`agent/main/host/sessions.ts`), where `unattended` is a required argument. When
it is true, `RUN_DENY_RULES` is appended to whatever `deny` the caller gave and reaches the CLI as
`--disallowedTools`. A caller can add to the deny and cannot shorten or replace it.

The callers, and what each states:

| Caller                                                                     | Capability                                    | `unattended` |
| -------------------------------------------------------------------------- | --------------------------------------------- | ------------ |
| Holis, a document sent to a Holi (`holis/main/index.ts`)                   | `agent.launch`, or `agent.job` on Codex       | true         |
| Automations, a scheduled or triggered run (`automations/main/index.ts`)    | `agent.launch`, or `agent.job` on Codex       | true         |
| Transcribe, the meeting scribe (`transcribe/main/scribe.ts`)               | `agent.launch`                                | true         |
| Transcribe, building a meeting's notes (`transcribe/main/engine.ts`)       | `agent.launch` on Claude Code and Pi          | true         |
| Community plugins, a delegated run (`community/main/index.ts`)             | `agent.launch`, or `agent.job` on Codex       | true         |
| A person's Ask AI on a document (`features/documents/document-agent.ts`)   | `agent.launch`, or `agent.job` on Codex       | false        |
| The mail label agent (`google/main/mail-label-agent.ts`), tools turned off | `agent.job`, or `agent.launch` on Pi          | false        |
| The merge agent (`agent/main/merge-agent.ts`), tools turned off            | `agent.job`, or `agent.launch` on Pi          | false        |
| `agent.scoped`, a fenced session a person watches                          | calls `sessions.launch` itself on Claude Code | false        |

Which of these count as unattended is a provisional call for the owner. Transcribe is included
because a transcript is other people's words. A person's own run on a document stays free to edit
a skill when asked.

**What is denied.** `RUN_DENY_RULES` (`packages/shared/src/run-rules.ts`) is one `Edit(...)` rule
for each of:

- the agent surface, read from `AGENT_SURFACE_FILES` and `AGENT_SURFACE_DIRS`
  (`packages/shared/src/path-safety.ts`), the lists `isAgentSurfacePath` reads: `AGENTS.md`,
  `CLAUDE.md`, `MEMORY.md`, `USER.local.md`, `.claude/`, `.holi/memory/`, `.holi/schedules/`,
  `.holi/holis/`;
- and, for runs only: `CLAUDE.local.md`, `AGENTS.override.md`, `.mcp.json`, `.codex/`, `.pi/`,
  `.agents/`, `.git/`, `.holi/state/` (`MACHINE_STATE_DIR`; its `commands.local.d` is on the
  agent's `PATH`) and `.holi/settings/` (which plugins run, and which agent).

The run-only names are not added to the app-wide agent surface, for the reason given under
Options. Whether `CLAUDE.local.md` belongs on that surface too is open.

A single name is spelled bare (`Edit(AGENTS.md)`, `Edit(.claude/**)`), the two shapes Claude Code
documents as matching at any depth in a deny, so a run also cannot write a `CLAUDE.md` or a
`.claude/` folder inside a folder it may otherwise write. A longer path is spelled with a leading
slash (`Edit(/.holi/memory/**)`), the documented form that anchors a rule given on the command
line to the primary working directory, which is the vault. The cost of the floating names is that
an unattended run cannot write a note that happens to be named `AGENTS.md`, `CLAUDE.md`,
`MEMORY.md`, `USER.local.md`, `CLAUDE.local.md` or `AGENTS.override.md` anywhere in the vault.

A Holi's own memory is not affected: `holi holis remember` and its sibling verbs are Bash commands
that main carries out (`holis/main/memory.ts`), not edits by the run.

**At parse.** One function, `runRuleError` (`packages/shared/src/run-rules.ts`), reads each item of
`allow` for both `parseHoliFile` and `parseScheduleFile`, and so for `holis.create`, `holis.update`
and `schedules.save`, which call those parsers. The Holi wizard calls it on each rule as it is
added. It refuses:

- An item that is not one rule: a bare tool name, `mcp__<server>__*`, or `Tool(specifier)` ending
  in its closing parenthesis with no comma or space outside a parenthesis. `Read,Edit`, `Read Edit`
  and `mcp__*` are refused whatever Claude Code would make of them. Parentheses are counted
  without reading quotes, so `Bash(echo ")")` is taken and `Bash(echo ")" Edit "(")` is not.
- For `Edit`, `Write`, `MultiEdit` and `NotebookEdit`, in any letter case:
  - a rule with no path, or a path holding a backslash or a parenthesis;
  - a path under `~`, an absolute `//` path, or one with a `..` segment;
  - a path with a segment that begins with a dot (`Edit(.claude/**)`, `Edit(**/.holi/holis/**)`,
    `Edit(.github/**)`), or that is one of the floating names above in any letter case
    (`Edit(tilbud/AGENTS.md)`, `Edit(**/agents.md)`);
  - a pattern that begins with a wildcard and holds a segment named `memory`, `schedules`,
    `holis`, `state` or `settings`, the folders under `.holi/` that are denied
    (`Edit(**/memory/**)`); `Edit(noter/memory/**)` is taken, since it cannot be under `.holi/`;
  - a pattern in which no segment is a whole name or a name up to its first dot: `Edit(**)`,
    `Edit(**/*.md)`, `Edit(a*)`, `Edit(**/s*/**)`.
- For `Bash` and `PowerShell`, in any letter case: the bare tool, and a specifier that is empty or
  begins with `*` or `:` (`Bash(*)`, `Bash(:*)`, `Bash(* --version)`). Nothing else about a shell
  rule is read.

`Edit(tilbud/**)`, `Edit(tilbud/a*)`, `Edit(journal.md)` and `Edit(**/task.*.md)` are still taken.
The parse check is what a person is told early, what keeps an approval dialog from showing
`Edit(**/.claude/**)` as something a run may do, and the only check there is on Pi. It is not the
protection of the agent surface on Claude Code: the deny at launch is.

A community plugin's manifest `agent.allow` is not read by `runRuleError`: it is checked only to
be one-line strings (`packages/shared/src/community-plugin.ts`), so `agent.allow: ['Edit']` still
launches with a bare `Edit`, now under the deny. Refusing such a manifest is a format change for
plugin authors and is left open.

**Files that already exist.** A Holi or schedule holding a rule that is now refused reads as
`invalid` with the reason, as any file that does not parse does. It cannot be approved, turned on,
sent work or run, and a schedule's clock passes it by. Its approval record is kept. The approval
fingerprint is unchanged, so every other approved Holi and schedule stays approved. Correcting the
rule changes `allow`, which is part of the fingerprint, so the corrected file asks for approval
again.

## Consequences

What this does not stop:

- **Shell rules.** `Bash(python:*)`, `Bash(sh -c:*)`, `Bash(tee:*)` and any other rule that names a
  program able to write files pass the parse check, and Claude Code says a Bash command can still
  change a file an `Edit` rule denies. Holi does not try to tell a safe command from an unsafe one.
  For these the defence is the approval dialog, which shows every rule before the first run and
  again after any change.
- **Tools that are not Claude Code's built-in file tools.** An MCP server's file tools, and
  whatever a rule such as `Agent`, `Task` or `Monitor` lets a run start, are outside what the
  documentation says an `Edit` deny covers. The parse check takes those rules as written.
- **Allow rules from elsewhere.** A run also has the allow rules in the vault's
  `.claude/settings.json` and in the Holi-managed Claude Code config folder
  (`agent/main/claude/config-dir.ts`), which no approval dialog shows. A deny still wins over
  them by the documented order.
- **Letter case.** `Edit(**/task.*.md)` matches `.HOLI/memory/task.x.md` as a pattern. If Claude
  Code compares paths by exact case, the deny misses it, and on a case-insensitive disk the write
  lands in `.holi/memory/`. The documentation is silent. This needs one try against a real
  `claude` before this record is accepted.
- **Codex.** A run on Codex is a job whose sandbox writes only the folders its `allow` names
  (`vaultSandbox`, `agent/main/host/jobs.ts`). That function refuses a write rule that is not a
  literal `folder/**`, any folder with a segment beginning with a dot, a path under `~`, and every
  rule that is neither a read, a write nor one of the Holi run verbs. So nothing at the vault root
  or under `.holi/` or `.claude/` is writable there, and Codex is given no deny list. Inside a
  folder it may write, a Codex run can still create `tilbud/CLAUDE.md`, `tilbud/AGENTS.md` or
  `tilbud/.claude/`, which the deny blocks on Claude Code. A rule the parse check takes and Codex
  cannot express (`Edit(**/task.*.md)`, `Edit(journal.md)`) refuses the run at launch, as before.
- **Pi.** `unattended` changes nothing on Pi: it enforces neither `allow` nor a deny, and a Pi run
  has the person's normal filesystem permissions. The approval dialog already says so.

Also not tried against a running Claude Code: that `--disallowedTools` beats `--allowedTools` given
on the same command line (it follows from the documented order), the any-depth match of the two
floating shapes, and what a relative pattern is matched against after the run changes directory.

Other consequences:

- Every caller of `agent.launch` and `agent.job` must now state `unattended`, and a call without
  it starts nothing. A plugin author who states false for a run nobody watches gets no deny;
  nothing checks the statement.
- An existing schedule or Holi with `Edit`, `Write`, `Bash` or a rule naming a hidden folder stops
  running until its owner names folders and approves it again.

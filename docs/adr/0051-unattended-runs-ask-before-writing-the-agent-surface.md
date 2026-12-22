# 0051: An unattended run asks before it writes what later runs read

- Status: Proposed
- Date: 2026-12-22

## Context

Some runs work without a person at their terminal, or at the document they edit, to read what
they are about to do: a document sent to a Holi, an automation, a meeting's scribe, a community
plugin's delegated run. This record calls such a run **unattended**, whether a clock or a
person's press started it. They read mail, the web, transcripts and files other people wrote, so
a run that may write `AGENTS.md`, `.claude/`, memory, a Holi or a schedule without asking can be
talked into changing what every later run is told. A person's approval covers one file's prompt or
soul and its `allow` list, not the rest of the vault. The intent was that `allow` names the
folders a run writes.

The code did not hold that line. A Holi's rule check refused a bare `Edit`, `Write` and `Edit(**)`
and nothing else: `Edit(/**)`, `Edit(**/*.*)`, `NotebookEdit`, `Bash`, `Bash(*)`, `Edit(.claude/**)`,
`Edit(AGENTS.md)` and an item holding two rules (`Read,Edit`) were all taken. A schedule's `allow`
had no check at all. So an allow rule could pre-approve a write to those files, and the rule
rested on recognising every spelling of a path pattern, which no list can do: `Edit(**/task.*.md)`,
the documented way to allow task files wherever they live, also matches
`.holi/memory/task.x.md`.

Without such an allow rule the run was already safe in the way Holi wants: Claude Code asked, and
the person saw "Needs you". The hole was pre-approval, not the write.

What Claude Code documents, and what this decision relies on. Quoted from
<https://code.claude.com/docs/en/permissions>, <https://code.claude.com/docs/en/settings>,
<https://code.claude.com/docs/en/cli-reference> and
<https://code.claude.com/docs/en/tools-reference>, read 2026-12-22:

- "Permission rules follow the format `Tool` or `Tool(specifier)`." A bare tool name matches every
  use, and "`Bash(*)` is equivalent to `Bash`".
- "Rules are evaluated in order: deny, then ask, then allow. The first match in that order
  determines the outcome, and rule specificity doesn't change the order." And: "a matching ask rule
  prompts even when a more specific allow rule also matches the same call."
- `--settings` takes a "Path to a settings JSON file or an inline JSON string". In the settings
  precedence it is "Command line: JSON you pass with `--settings <file-or-json>`, for one session
  only", above the project's and the user's files and below managed settings. `permissions.ask` is
  a settings key: "Prompt before listed tool uses". There is no command line flag for ask rules.
- "`Edit` rules apply to all built-in tools that edit files." A path rule on `Write`,
  `NotebookEdit` or `MultiEdit` is accepted and never matched: "use `Edit(docs/**)` in place of
  `Write(docs/**)`".
- A path is read as a gitignore pattern. `//path` is absolute, `~/path` is under the home folder,
  `path` or `./path` is "relative to current directory", and `/path` is "relative to the settings
  source". What `/path` means in an inline JSON string is not stated.
- Depth. "Bare filenames follow gitignore semantics and match at any depth", blocking any such
  file "at or under a directory the rule anchors at, such as the current directory. On Claude Code
  v2.1.325 or later, anchors include the directory you started in and each additional directory".
  "A relative pattern with one directory before `/**`, such as `src/**`, matches deeper in a deny
  or ask rule than in an allow rule." "Every other pattern shape matches at the same depth in
  every rule type".
- "Read and Edit deny rules apply to Claude's built-in file tools." "In Bash, some commands can
  still read or change a denied file."
- "When Monitor runs a command, it uses the same permission rules as Bash".
- "Allow rules accept tool-name globs only after a literal `mcp__<server>__` prefix", as
  `mcp__github__get_*`; an unanchored glob such as `*` or `mcp__*` is skipped.
- The `--allowedTools` example passes each rule as its own argument. `claude --help` on this
  machine describes the flag as a "Comma or space-separated list of tool names". Neither says how
  one argument holding a comma or a space is split.
- "Some calls still aren't pre-approved, such as writes to protected paths". The list of protected
  paths is on <https://code.claude.com/docs/en/permission-modes>; it was read through a summary,
  not verbatim, and names `.git`, `.claude` and `.mcp.json` among others. This works in the
  decision's favour and nothing here depends on it.

The pages do not say whether paths or tool names are matched by letter case, whether an anchor
follows a `/cd`, whether an `Edit` rule reaches an MCP server's tools, whether a subagent inherits
a rule, or what an ask rule does in a `--bg` session. Holi's Inbox already depends on a background
session's ordinary permission prompt reaching the person.

What Codex and Pi read from a project was taken from their documentation through a summary, not
verbatim: Codex reads `AGENTS.override.md` before `AGENTS.md` in each folder from the project root
down, and a trusted project's `.codex/`; Pi reads a trusted project's `.pi/` and `.agents/skills/`.
Holi itself writes `.codex/hooks.json` into a vault (`agent/main/codex/hook-config.ts`).

## Options considered

- A longer list of refused spellings in the rule check. It is what failed: the patterns that cover
  a protected path are unbounded.
- Require every write rule to begin with a literal folder (`Edit(tilbud/**)` only). Simple, and
  what Codex's sandbox already demands, but it refuses `Edit(**/task.*.md)`, which people's files
  hold today.
- A deny list at launch (`--disallowedTools`). It closes the hole, but a deny is a flat refusal:
  a run that wanted to save a memory file or touch a setting used to ask the person and would now
  be refused without a word. Holi keeps each agent's own permission prompts.
- One launch function in core main that both plugins call. It put the agent plugin's capability
  names and provider branching in core, against [ADR 0013](0013-plugin-capability-seams.md), and a
  plugin that called `agent.launch` directly got nothing.
- A rules argument each caller fills in. A caller can pass an empty one or forget.
- Hooks (`PreToolUse`) that inspect each write, or ask rules in the vault's `.claude/settings.json`.
  The first is a second permission system; the second is a file the run itself may be allowed to
  write.
- Widening the app-wide agent surface (`AGENT_SURFACE_FILES`, `isAgentSurfacePath`) to everything
  a run must ask for. That definition also decides what a vault app may read, what search and the
  asset and page schemes serve, which notes take comments and which files show frontmatter rows.
- The agent adds ask rules for one launch when its caller states that the run is unattended, plus
  a grammar that refuses what can be recognised with certainty.

## Decision

**The caller states it, the agent enforces it.** `agent.launch` and `agent.job` refuse a call that
does not carry `unattended`, true or false. Callers build their parameters with `agentRun`
(`packages/shared/src/run-rules.ts`), a typed pass-through, so leaving the statement out does not
compile. On Claude Code a run with tools goes through `sessions.launch`
(`agent/main/host/sessions.ts`), where `unattended` is a required argument: when it is true, the
launch carries `--settings` with `permissions.ask` set to `runAskRules(<vault root>)`. A caller
cannot pass, shorten or replace that list. A job with tools turned off goes to `jobs.start`
instead and the statement has no effect there, since it has nothing to write with.

An ask rule, not a deny: the run still asks the person, as it did before, and no `allow` rule can
answer in their place.

The callers, and what each states:

| Caller                                                                   | Capability                                    | `unattended` |
| ------------------------------------------------------------------------ | --------------------------------------------- | ------------ |
| Holis, a document sent to a Holi (`holis/main/index.ts`)                 | `agent.launch`, or `agent.job` on Codex       | true         |
| Automations, a scheduled, triggered or Run now run                       | `agent.launch`, or `agent.job` on Codex       | true         |
| Transcribe, the meeting scribe (`transcribe/main/scribe.ts`)             | `agent.launch`                                | true         |
| Transcribe, a build from a meeting card (`transcribe/main/engine.ts`)    | `agent.launch` on Claude Code and Pi          | true         |
| Community plugins, a delegated run (`community/main/index.ts`)           | `agent.launch`, or `agent.job` on Codex       | true         |
| The mail label agent (`google/main/mail-label-agent.ts`), tools off      | `agent.job`, or `agent.launch` on Pi          | true         |
| The merge agent (`agent/main/merge-agent.ts`), tools off                 | `agent.job`, or `agent.launch` on Pi          | true         |
| A person's Ask AI on a document (`features/documents/document-agent.ts`) | `agent.launch`, or `agent.job` on Codex       | false        |
| `agent.scoped`, a fenced session in a terminal                           | calls `sessions.launch` itself on Claude Code | false        |
| The native job scenario (`scripts/production-app-job-scenario.mjs`)      | `agent.job`                                   | false        |

Which of these count as unattended is a provisional call for the owner. A meeting build is started
by a press and told to work in a code repository; it is true because nobody reads its steps. The
rules anchor at the vault, so they do not reach that repository's own `CLAUDE.md` when it lies
outside the vault. Ask AI is false because the person is at the document it edits.

**What a run must ask for.** `runAskRules` gives an `Edit(...)` rule for each of:

- the agent surface, read from `AGENT_SURFACE_FILES` and `AGENT_SURFACE_DIRS`
  (`packages/shared/src/path-safety.ts`), the lists `isAgentSurfacePath` reads: `AGENTS.md`,
  `CLAUDE.md`, `MEMORY.md`, `USER.local.md`, `.claude/`, `.holi/memory/`, `.holi/schedules/`,
  `.holi/holis/`;
- and, for runs only: `CLAUDE.local.md`, `AGENTS.override.md`, `.mcp.json`, `.codex/`, `.pi/`,
  `.agents/`, `.git/`, `.holi/state/` (`MACHINE_STATE_DIR`; its `commands.local.d` is on the
  agent's `PATH`) and `.holi/settings/` (which plugins run and which agent, and also the theme and
  the icons, which now ask as well).

The run-only names are not added to the app-wide agent surface, for the reason given under
Options. Whether `CLAUDE.local.md` belongs on that surface too is open.

Each path is spelled twice. Relative (`Edit(AGENTS.md)`, `Edit(.claude/**)`,
`Edit(.holi/memory/**)`): a bare filename and a single folder before `/**` are the two shapes
documented to match at any depth in an ask rule, so a run also asks before writing a `CLAUDE.md`
or a `.claude/` folder inside a folder it may otherwise write; a longer path matches where it is
anchored. And absolute (`Edit(//Users/ada/vault/AGENTS.md)`), which does not depend on what the
current directory is. The absolute forms are left out when the vault's root is not a plain POSIX
path, which includes every Windows path: the documentation does not say how to spell one. Holi
sets no minimum Claude Code version, so on a version before 2.1.325 the relative forms anchor at
the current directory alone.

The cost of the floating names: an unattended run asks before writing a note that happens to be
named `AGENTS.md`, `CLAUDE.md`, `MEMORY.md`, `USER.local.md`, `CLAUDE.local.md` or
`AGENTS.override.md` anywhere in the vault.

A Holi's own memory is not affected: `holi holis remember` and its sibling verbs are Bash commands
that main carries out (`holis/main/memory.ts`), not edits by the run.

**At parse.** One function, `runRuleError` (`packages/shared/src/run-rules.ts`), reads each item of
`allow` for both `parseHoliFile` and `parseScheduleFile`, and so for `holis.create`, `holis.update`
and `schedules.save`, which call those parsers. The Holi wizard calls it on each rule as it is
added. It refuses:

- An item that is not one rule: a tool name, an MCP tool glob after a literal server
  (`mcp__github__get_*`), or `Tool(specifier)` that ends in `)` and has no space or comma after
  its first `)`. The CLI's own example, `"Bash(git *) Edit"`, shows that a space before the first
  `)` does not end a rule, so `Bash(git log *)` and `Edit(./Finance (2024)/**)` are taken, and `Read,Edit`, `Read Edit`,
  `mcp__*` and `Bash(echo $(date) Edit x)` are refused whatever Claude Code would make of them.
- For `Edit`, `Write`, `MultiEdit` and `NotebookEdit`, in any letter case:
  - a rule with no path, or a path holding a backslash;
  - a path under `~`, an absolute `//` path, or one with a `..` segment;
  - a segment that begins with a dot (`Edit(.claude/**)`, `Edit(**/.holi/holis/**)`,
    `Edit(.github/**)`);
  - a segment that does not begin with `*` and matches one of the single protected names, read
    as a glob in any letter case (`Edit(tilbud/AGENTS.md)`, `Edit(AGENTS.*)`, `Edit(a*)`,
    `Edit(tilbud/a*)`, `Edit(?claude/x)`);
  - the same for `memory`, `schedules`, `holis`, `state` and `settings`, the protected folders
    under `.holi/`, when the pattern's first segment holds a wildcard (`Edit(**/memory/**)`,
    `Edit(*/memor?/a.md)`, `Edit(**/s*/**)`, `Edit(kunde-*/settings/**)`); `Edit(noter/memory/**)`
    is taken, since it cannot be under `.holi/`;
  - a pattern in which no segment begins with a literal character: `Edit(**)`, `Edit(**/*.md)`.
- For `Bash`, `PowerShell` and `Monitor`, in any letter case: the bare tool, and a specifier that
  is empty or begins with `*` or `:` (`Bash(*)`, `Bash(:*)`, `Bash(* --version)`). Nothing else
  about a shell rule is read.

`Edit(tilbud/**)`, `Edit(tilbud/*.md)`, `Edit(journal.md)`, `Edit(**/task.*.md)` and
`Edit(**/kladde-*.md)` are taken. `Write(tilbud/**)` and `MultiEdit(tilbud/**)` are taken under the
same grammar although Claude Code never matches them: they pre-approve nothing there, and on Codex
they name a writable folder.

The parse check is what a person is told early, what keeps an approval dialog from showing
`Edit(**/.claude/**)` as something a run may do, and the only check there is on Pi. On Claude Code
it is not what protects these files: the ask rules are.

A community plugin's manifest `agent.allow` is not read by `runRuleError`: it is checked only to
be one-line strings (`packages/shared/src/community-plugin.ts`), so `agent.allow: ['Edit']` still
launches with a bare `Edit`, now under the ask rules. Refusing such a manifest is a format change
for plugin authors and is left open.

**Files that already exist.** A Holi or schedule holding a rule that is now refused reads as
`invalid` with the reason, as any file that does not parse does. It cannot be approved, turned on,
sent work or run, and a schedule's clock passes it by. Its approval record is kept. The approval
fingerprint is unchanged, so every other approved Holi and schedule stays approved. Correcting the
rule changes `allow`, which is part of the fingerprint, so the corrected file asks for approval
again.

## Consequences

Not tried against a running Claude Code, and to be tried once before this record is accepted:

- That `--settings` with `permissions.ask` takes effect in a session started with `--bg`, and that
  the prompt reaches the person as any other does. If it does not, a run is where it was before
  this change, less what the parse check refuses.
- **Letter case.** `Edit(**/task.*.md)` matches `.HOLI/memory/task.x.md` as a pattern. If Claude
  Code compares paths by exact case, the ask rule misses it, and on a case-insensitive disk the
  write lands in `.holi/memory/`.
- That an ask rule beats an allow rule given as a flag on the same command line (it follows from
  the documented order), and the any-depth match of the two floating shapes.
- How Claude Code splits one `--allowedTools` argument. The parse check assumes only that a space
  or comma before a rule's first `)` does not split it.

What this does not stop:

- **Shell rules.** `Bash(python:*)`, `Bash(sh -c:*)`, `Bash(tee:*)` and any other rule that names a
  program able to write files pass the parse check, and Claude Code says a Bash command can still
  change a file an `Edit` rule covers. Holi does not try to tell a safe command from an unsafe
  one. For these the defence is the approval dialog, which shows every rule before the first run
  and again after any change.
- **Tools that are not Claude Code's built-in file tools.** An MCP server's file tools, and
  whatever a rule such as `Agent` or `Task` lets a run start, are outside what the documentation
  says an `Edit` rule covers. The parse check takes those rules as written.
- **Patterns the parse check cannot be sure of.** `Edit(**/SKILL.md)`, `Edit(**/settings.json)`,
  `Edit(**/app.yaml)`, `Edit(tilbud/*.md)` and `Edit(tilbud/*claude/**)` can match a protected file and
  are taken. On Claude Code the ask rules still cover them; on Pi nothing does.
- **Allow rules from elsewhere.** A run also has the allow rules in the vault's
  `.claude/settings.json` and in the Holi-managed Claude Code config folder
  (`agent/main/claude/config-dir.ts`), which no approval dialog shows. An ask rule still wins over
  them by the documented order.
- **Codex.** A run on Codex is a job whose sandbox writes only the folders its `allow` names
  (`vaultSandbox`, `agent/main/host/jobs.ts`). That function refuses a write rule that is not a
  literal `folder/**`, any folder with a segment beginning with a dot, a path under `~`, and every
  rule that is neither a read, a write nor one of the Holi run verbs. So nothing at the vault root
  or under `.holi/` or `.claude/` is writable there, and Codex is given no rules of this kind.
  Inside a folder it may write, a Codex run can still create `tilbud/CLAUDE.md`, `tilbud/AGENTS.md`
  or `tilbud/.claude/`, which asks on Claude Code. A rule the parse check takes and Codex cannot
  express (`Edit(**/task.*.md)`, `Edit(journal.md)`) refuses the run at launch, as before.
- **Pi.** `unattended` changes nothing on Pi: it enforces neither `allow` nor an ask rule, and a Pi
  run has the person's normal filesystem permissions. The approval dialog already says so.

Other consequences:

- Every caller of `agent.launch` and `agent.job` must state `unattended`, and a call without it
  starts nothing. A caller that states false for a run nobody reads gets no ask rules; nothing
  checks the statement.
- An unattended run now asks before writing `.holi/settings/` (the theme and icons included),
  `.holi/state/`, `.git/` and the other run-only names even where an allow rule used to cover them.
- An existing schedule or Holi with `Edit`, `Write`, `Bash`, `Monitor` or a rule naming a hidden
  folder stops running until its owner names folders and approves it again.

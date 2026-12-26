# 0085: A background run asks before it writes what steers agents

- Status: Accepted
- Date: 2026-12-25

## Context

The wizard, the approval dialogs and the automation editor say that a run asks for everything its
`allow` rules do not cover. Holi started Claude Code background sessions without a permission mode,
and Claude Code then starts them in auto mode, where it writes files in the vault without asking. So
a Holi's or an automation's run could write `AGENTS.md`, memory, another Holi or a schedule with no
rule and no question. An allow rule of the shape `**/<file>` could reach the same files
([ADR 0051](0051-one-shared-check-for-allow-rules.md)). What such a file says is read by every later
run, on every machine the vault syncs to.

Observed with Claude Code 2.1.358 on macOS, 2026-12-25. The real program ran in a throwaway folder
with its own config directory, started with the arguments Holi uses, against a local stand-in for
the model that asked for fixed tool calls. No model took part, so nothing here is about what a model
chooses to do.

- With no flag a `--bg` session starts in `auto`. It wrote a file no rule covered, and
  a file in `.holi/memory/`, without asking.
- With `--permission-mode default` it wrote what a rule covered, read files in the vault and ran read-only shell
  commands without asking, and asked for any other write, command or web fetch. The flag won over
  `defaultMode` in the vault's `.claude/settings.local.json`.
- An `Edit(<path>)` rule under `permissions.ask` in `--settings` asked in `default`, `acceptEdits`
  and `auto`, and won over allow rules from the command line and from the vault's settings. It held
  for `Write` and `Edit`, and for a subagent's write.
- The session then lists as `blocked`, waiting on a `permission prompt`, which Holi shows as Needs
  you. After a yes in its terminal the write was made and the run went on.
- With the ask rules and no mode flag a session still started in `auto`. It wrote an ordinary file
  without asking, asked before `AGENTS.md` and `.holi/memory/`, and went on to the end after a yes
  to each. It also stopped at `AGENTS.md` when `Edit(**)` was allowed on the command line and in the
  vault's settings, when those settings chose `acceptEdits`, and when it was started in
  `bypassPermissions`. In `dontAsk` the protected writes were refused without a question, and the
  run went on.
- A relative rule matched in another letter case, through `./`, `..`, an absolute path and a symlinked
  parent, after a `cd`, and in a folder that did not exist yet. `AGENTS.md`, `CLAUDE.md` and
  `.claude/**` matched in any folder; `.holi/memory/**` matched only at the top of the vault.
- Mode, allow rules and ask rules were kept by `claude respawn` and by attaching to a stopped
  session. A fork (`--resume --fork-session`, Holi's Duplicate) carried over neither the allow nor
  the ask rules; the copy did still ask before a write.
- An ask rule for `Edit` did not stop a program that an allowed shell rule starts, nor a file tool of
  an MCP server that a rule allows. An MCP call no rule covers asked.
- `Bash(holi holis remember <id>:*)` ran without a question for its own id and asked for another.

## Options considered

- Ask rules only, leaving the mode. The named files are held, but a run still writes everything else
  without asking, which is not what the approval says.
- The mode only. An allow rule can still cover a protected file.
- `dontAsk`, or deny rules. A run would be refused and nobody would know it wanted to write there.
- The mode and rules in the vault's `.claude/settings.json`. It would change a person's own sessions,
  and is itself a file a run may want to write.
- A required flag on every caller of `agent.launch` and `agent.job`. A caller can state it wrongly,
  and nothing is gained over a default that asks.
- Both, by default, in the one function every such launch goes through, with one way out.

## Decision

`sessions.launch` (`agent/main/host/sessions.ts`) takes what the run asks about as `permissions`,
one of three words (`RunPermissions` in `packages/shared/src/run-rules.ts`):

- `asking`, when the caller says nothing: `--permission-mode default`, and `--settings` with
  `permissions.ask` set to `RUN_ASK_RULES`.
- `guarded`: the same ask rules without a mode. The session starts in the mode it would have
  started in anyway and asks only before a file tool writes one of those files.
- `unguarded`: neither.

`RUN_ASK_RULES` is `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md`, `MEMORY.md`,
`USER.local.md`, `.mcp.json`, `.claude/**`, `.holi/memory/**`, `.holi/holis/**`,
`.holi/schedules/**` and `.holi/settings/**`. A caller cannot shorten the list. `default` is the
config name of the mode Claude Code shows as manual.

| Caller                                                  | Permissions | Mode              | Ask rules |
| ------------------------------------------------------- | ----------- | ----------------- | --------- |
| A document sent to a Holi, and an automation's Holi run | `asking`    | `default`         | yes       |
| An automation's own run                                 | `asking`    | `default`         | yes       |
| A community plugin's delegated run                      | `asking`    | `default`         | yes       |
| `agent.job` on Claude Code, when it has tools           | `asking`    | `default`         | yes       |
| A build or action sent from a meeting                   | `guarded`   | Claude Code's own | yes       |
| `agent.scoped`, a vault app made from a note            | `guarded`   | Claude Code's own | yes       |
| Ask AI on a document                                    | `unguarded` | Claude Code's own | no        |
| A meeting's scribe                                      | `unguarded` | Claude Code's own | no        |

A build or an action from a meeting carries no allow rules, so in the asking mode it would stop at
its first edit. It and `agent.scoped` are work a person just started, and neither is expected to
change what steers agents, so they keep their mode and ask only there. A person can answer both:
the session waits at Needs you, on the meeting's task or on the note, and opens in its terminal.

Ask AI does what a person at that document just asked, which may be to edit `AGENTS.md`. The scribe
has every file tool denied, so an ask rule would add nothing, and in the asking mode a call to one
of its profile's MCP servers would stop it during the meeting.

A Holi's own memory commands are shell commands that Holi carries out, allowed by name
([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)), so remembering needs no answer.

## Consequences

- An asking run now stops at Needs you for anything its rules do not cover. One that got by without
  a rule before, because auto mode let it, needs the rule or an answer. That includes reading
  outside the vault.
- A run that waits still counts as working. An automation skips its next times until it is answered,
  and Holi holds the vault's sync during the run's turn, for ten minutes at most. A community plugin
  that lists its runs sees `running`.
- Writing shared vault memory with a file tool waits for a person, as the owner decided.
- A build from a meeting that is asked to change agent instructions, a Holi or an automation waits
  for a yes at each such file.
- Where a vault's settings choose `dontAsk`, a guarded run is refused those files instead of
  waiting.
- **Shell rules stay open.** A run with a rule for a program that can write files can write the
  protected ones too. The approval dialog showing that rule is what a person decides on.
- MCP tools that write files are not covered by the ask rules either, once a rule allows them.
- Files that steer other agents (`.codex/`, `.agents/`, `.pi/`) are not on the list. An asking
  run asks for them unless an allow rule matches. A guarded run can write them.
- A duplicate of a run is a session a person starts, without the run's rules.
- A session started before this change keeps the options it was started with.
- Codex and Pi are unchanged, meeting builds and `agent.scoped` included. A Codex job writes only
  the folders its rules name, none of them hidden. Pi enforces neither allow nor ask rules.
- Not tried: Windows, a case-sensitive disk, and other versions of Claude Code.

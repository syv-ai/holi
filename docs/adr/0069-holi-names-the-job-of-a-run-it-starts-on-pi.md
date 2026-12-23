# 0069: Holi names the job of a run it starts on Pi

- Status: Proposed
- Date: 2026-12-23

## Context

[ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md) has main refuse a run of one Holi that
writes another Holi's memory, and [ADR 0059](0059-a-holis-report-belongs-to-its-run.md) binds a
report to the run that made it. Both decide from the calling session's job, which the `holi`
script read from `$CLAUDE_JOB_DIR` and nowhere else. Claude Code sets that variable for its own
background jobs. Pi sets nothing like it, and Holi's Pi launcher did not either, so every `holi`
command from a Pi run named no job. A Pi run of the Holi `proposal` running
`holi holis remember assistant "…"` was answered `remembered`.

Both ADRs left open what a Pi run of a Holi should be held to.

Holi starts a Pi run itself, as a process it owns, and gives it an id of eight hex digits before
it spawns it. That id is the `sessionId` the launch answers and the job Holis records for the
Holi. Main already had everything it needed except the run saying which one it is.

## Options considered

For how a Pi run names itself:

- Set `CLAUDE_JOB_DIR` in the Pi run's environment. Nothing new to read, but the name says a
  folder of Claude Code's that does not exist, and the Git hooks and the status line read the
  same variable for things only a Claude Code job has.
- A second check in main for Pi, such as refusing every memory write that names no job in a Pi
  vault. Two rules to keep alike, and it refuses a person's terminal while the run it is meant to
  stop is still not known.
- A variable of Holi's own that the launcher sets and the `holi` script reads.

For a memory write that names no job:

- Refuse it. A person's terminal names no job either, and the same call with `--job` and any id
  main has not recorded is let through as a plain session, so refusing only the missing job stops
  nothing. Refusing every job main has not recorded for that Holi is the option ADR 0049 turned
  down, because a plain agent session and a resumed run would lose a command they may rightly
  use. A run can also write `MEMORY.md` with its own file tools, on Pi without being asked.
- Leave it as ADR 0049 has it.

## Decision

**A run Holi starts on Pi carries its job in `HOLI_JOB`.** `createPiBackground` passes the run's id
to `buildPiEnv`, and `buildAgentEnv` sets the variable from its `job` option. The name is one
constant, `JOB_ENV` in `main/bridge/env-file.ts`, exported to plugins through `plugin-api`.

**The `holi` script sends `HOLI_JOB` as the job, ahead of `$CLAUDE_JOB_DIR`.** The POSIX script
sends its value as it is. The Windows client sends it when it is eight hex digits, the test it
already applied to the job folder's name. Holi's own variable comes first because Holi set it for
the run it started; a job folder beside it was inherited.

**No agent Holi starts inherits the variable.** `buildAgentEnv` removes `HOLI_JOB` from the
environment it is given before it sets its own, so a Claude Code or Codex session, and a Pi
session a person drives in a terminal tab, never carries the job of whatever Holi itself was
started from.

**Main's check is the one it had.** `Holis.writing` and `Holis.report` look the job up in the
jobs Holis recorded, whichever agent ran it. Nothing in the Holis plugin changes. A Pi run of one
Holi that writes another's memory is refused with `FORBIDDEN`, and so is a run of a removed Holi.

**A memory write that names no job is still taken**, as in ADR 0049. `Holis.writing` keeps its
required `job` argument and its callers pass what they passed:

- `holis.remember`, `holis.revise`, `holis.forget` (CLI): the job the script sent, or null.
- `holis.save` (UI): null, the person's own edit.
- An automation has no call of its own. Its run of a Holi is a run like a sent one and writes
  through the same three commands.

## Consequences

A report from a Pi run now names its job too, so it lands on that run's own record and not on
the Holi's latest, and a Pi run of another Holi is refused. A report that names no job in a Pi
vault is still taken and lands on the latest run; ADR 0059's refusal of it stays with Claude Code.

Every command that binds the calling session takes a Pi run's id where it took none:
`holi agent notify` records it as the session the notice opens, and the meeting commands that take
the calling session receive it.

The Git pre-commit hook and the status line still read `$CLAUDE_JOB_DIR` only.

Known limits:

- As with `$CLAUDE_JOB_DIR`, the variable is the run's to change. A run that unsets it, sets
  another value or posts to the bridge itself is not stopped by main, and Pi asks a person
  nothing before it does.
- A Pi run can write another Holi's `MEMORY.md` with its file tools. This decision stops the
  command, not the file write.
- A Pi run older than the `JOBS_KEPT` jobs kept for its Holi is a job recorded nowhere and is
  not refused, as on Claude Code.
- Codex is unchanged. Its run has no `holi` on its `PATH`, no `HOLI_BIN` and a sandbox without
  network, so it cannot call the memory commands at all, and it is given no job to name.
- The Windows client's change is not covered by a test that runs off Windows.

Open points for the owner: whether a memory write that names no job should be refused where the
vault's agent names every run, which takes the commands from a person's terminal, and whether a
report that names no job should be refused in a Pi vault as it is in a Claude Code one.

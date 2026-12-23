# 0069: Holi names the job of a run it starts on Pi, and a memory command answers only a recorded run

- Status: Proposed. The rule for whom the memory commands answer is the owner's decision of
  2026-12-23; the rest is proposed.
- Date: 2026-12-23

## Context

[ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md) has main refuse a run of one Holi that
writes another Holi's memory, and [ADR 0059](0059-a-holis-report-belongs-to-its-run.md) binds a
report to the run that made it. Both decide from the calling session's job, which the `holi`
script read from `$CLAUDE_JOB_DIR` and nowhere else. Claude Code sets that variable for its own
background jobs. Pi sets nothing like it, and Holi's Pi launcher did not either, so every `holi`
command from a Pi run named no job. A Pi run of the Holi `proposal` running
`holi holis remember assistant "…"` was answered `remembered`.

Holi starts a Pi run itself, as a process it owns, and gives it an id of eight hex digits before
it spawns it. That id is the `sessionId` the launch answers and the job Holis records for the
Holi. Main already had everything it needed except the run saying which one it is.

ADR 0049 also let two callers through: a call that named no job, and a job main had recorded for
no Holi. It turned down refusing them because a person's terminal and a plain agent session would
lose the commands, and left that to the owner.

## Options considered

For how a Pi run names itself:

- Set `CLAUDE_JOB_DIR` in the Pi run's environment. Nothing new to read, but the name says a
  folder of Claude Code's that does not exist, and the Git hooks and the status line read the
  same variable for things only a Claude Code job has.
- A second check in main for Pi. Two rules to keep alike.
- A variable of Holi's own that the launcher sets and the `holi` script reads.

For a memory command that names no job, or a job main has not recorded:

- Take it, as ADR 0049 did. A run that drops its variable, or a session that is no Holi's, then
  writes any Holi's memory by the command.
- Refuse it. The commands are a run's own; a person has the Holi's page and the file.

For a notice from a Pi run, which now names its session and has no terminal to open:

- Refuse the click in `agent.open` only. The row would still be offered as openable and answer an
  error, and after a restart main no longer knows the id was a Pi run's.
- Leave the session off the notice when it is written, and refuse in `agent.open` as well.

## Decision

**A run Holi starts on Pi carries its job in `HOLI_JOB`.** `createPiBackground` passes the run's id
to `buildPiEnv`, and `buildAgentEnv` sets the variable from its `job` option. The name is one
constant, `JOB_ENV` in `main/bridge/env-file.ts`, exported to plugins through `plugin-api`.

**The `holi` script sends `HOLI_JOB` as the job, ahead of `$CLAUDE_JOB_DIR`.** Holi's own variable
comes first because Holi set it for the run it started; a job folder beside it was inherited. The
POSIX script sends a value that is not empty as it is. The Windows client sends it when it is
eight lower-case hex digits, the test it already applied to the job folder's name; there a value
that is set and is not eight hex digits sends no job at all, and the job folder is not read in
its place.

**No agent and no terminal Holi starts inherits the variable.** `buildAgentEnv` removes
`HOLI_JOB` from the environment it is given before it sets its own, so a Claude Code or Codex
session, a Codex job and a Pi session a person drives in a terminal tab never carry the job of
whatever Holi itself was started from. Holi's plain terminal drops it too (`shellEnv` in
`main/terminal/terminals.ts`). Git, its hooks and community plugin processes take Holi's own
environment as it is, the variable included when Holi was started with one. Holi puts no `holi`
on their `PATH`.

**The memory commands answer only a run main has on record, and only for that run's own Holi
(the owner's decision).** `holis.remember`, `holis.revise` and `holis.forget` reach the files
through `Holis.writing`, whose `writer` argument is required and says who is writing:

- `holis.remember`, `holis.revise`, `holis.forget` (CLI): `{ by: 'run', job }`, with the job the
  script sent or null.
- `holis.save` (UI): `{ by: 'person' }`, the person's own edit on the Holi's page. It is not
  checked against a job.
- An automation has no call of its own. Its run of a Holi is started by `Holis.run`, which records
  the job, and writes through the same three commands.

For `{ by: 'run' }`, `writing` refuses with `FORBIDDEN`, before the memory is read:

- a call that names no job;
- a job retired with its Holi;
- a job recorded for no Holi;
- a job recorded for another Holi.

This takes the commands from a person's terminal on purpose. A person writes a Holi's memory on
its page or in the file. It also takes them from a plain agent session and from an automation's
run that is no Holi's.

**It stops a mistake, not a run that means to get around it.** The job is a variable in the run's
own environment. A run that sets `HOLI_JOB` to another run's id, that unsets it and passes
`--job`, that posts to the bridge itself, or that writes `MEMORY.md` with its file tools is not
stopped by main, and Pi asks a person nothing before it does. Confining a run is #1448's.

**Three runs main does not know are refused, and are told what to do.** A run can call in the
moment between its start and Holis recording its job, a run older than the `JOBS_KEPT` jobs kept
for its Holi is recorded nowhere, and a Claude Code run resumed into a new job names a job Holis
never recorded. Each is a job recorded for no Holi. The refusal's next step tells
the run to try once more if it has only just started, and otherwise to say in its reply what it
would have remembered and not to retry. It also says where a person edits the memory, because a
plain Claude Code session names a job too and gets the same refusal. The first moment is one local
file write on Pi. On Claude Code it also spans one `claude agents --json --all` call, which Holi
makes after the run has started and before Holis records the job; how long that takes in practice
was not measured. A run has to take its prompt, ask its model and run a tool before it can call,
so the first is not expected on either.

**A report that names no job is refused where the vault's agent names every run**, which is now
Claude Code and Pi (`NAMES_ITS_RUNS` in `holis/main/holis.ts`). ADR 0059 refused it for Claude
Code only, because a Pi run could name none. On any other agent it is taken as before.

**A notice records no session that has no terminal.** `agent.notify` leaves the session off a
notice whose session is a Pi run of this activation (`opensNothing`, answered by the Pi
launcher's `ran`), so the Inbox row is not offered as something to open, as before this change.
The write is the clean side: the entry is kept on disk, and after a restart nothing remembers
that an id was a Pi run's. `agent.open`, `agent.message`, `agent.respawn` and `agent.duplicate`
ask the same `ran`, which also knows a run that has left the session list, and so hand no Pi
run's id to Claude Code's session manager within the activation that started it. After the vault
is opened again or Holi restarts, an old Pi id is not known to be Pi's and is handed over.

## Consequences

`holi holis remember`, `revise` and `forget` typed in a terminal, or run by a session that is not
a Holi's run, are refused where they were taken.

A report from a Pi run names its job, so it lands on that run's own record and not on the Holi's
latest. ADR 0059's refusals now reach Pi: a Pi run of another Holi, a Pi run that is no Holi's
and a Pi run older than the jobs kept are refused, and an automation's Pi run of a Holi is
answered `UNAVAILABLE` because it has no record to carry a report.

A run loses the memory commands once 200 later runs of the same Holi are recorded (`JOBS_KEPT`),
an automation's runs included, even if it is still open.

A Pi run can no longer name another session in `holi agent notify --session`: the command is
always the calling run's own, as it already was inside a Claude Code job.

The meeting commands that take the calling session receive a Pi run's id where they received
none. A Pi run that is not the meeting's scribe is refused as any other session is.

The Git pre-commit hook and the status line still read `$CLAUDE_JOB_DIR` only.

Known limits:

- Everything under "It stops a mistake" above.
- A Pi run's `HOLI_JOB` reaches every process it starts, which then speaks as that run.
- `agent.notify` knows a Pi run only within the activation that started it. Pi runs do not
  outlive Holi, so a notice from one is written while it is known.
- `buildAgentEnv` does not remove an inherited `$CLAUDE_JOB_DIR`; a session Holi starts while Holi
  itself runs inside a Claude Code job still names that job.
- Codex is unchanged. Its run has no `holi` on its `PATH`, no `HOLI_BIN` and a sandbox without
  network, so it cannot call the memory commands at all, and it is given no job to name.
- The Windows client's order of the two variables is tested by running its text under Node on
  any platform. `holi.exe` and the bundled runtime around it are not.

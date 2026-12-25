# 0086: Removing an automation or a Holi stops its runs

- Status: Proposed
- Date: 2026-12-25

## Context

`schedules.remove` deleted an automation's file and its state in `schedules.json` and left a run
already recorded as started alone ([#1454](https://github.com/syv-ai/holi/issues/1454)). Its
session went on, nothing closed it when its turn ended, and an automation made again under that
name started a run beside it. `holis.remove` did the same: the session went on, its reports and
memory commands were refused because its Holi was gone, and nothing on screen said so.

The owner decided on 2026-12-24, for both: the question that asks to remove says that a run is in
progress, and confirming stops the run. What the run already changed in the vault stays.

## Options considered

- Where the run is stopped. The renderer knows the live sessions, but its list can be empty while
  it loads and it cannot see a launch under way. Main's `remove` is the one function a removal
  goes through.
- What comes first. Deleting first and stopping after leaves a run with nothing that names it when
  the stop fails. Stopping first can leave a stopped run beside an automation that is still there
  when the delete fails, which a person sees and can try again.
- A stop that fails or does not answer: delete anyway and say so, or refuse. Refusing keeps the
  automation or the Holi listed with its run.
- How the automation learns that its run was stopped with its Holi. A plugin hears only plugins it
  requires, and automations do not require Holis. Holis calls a capability instead, as the
  scheduler calls `holis.run`.
- Whether to stop a run when its file goes away outside Holi, by hand or by a pull. The decision is
  about a person who confirmed a question. Nobody was asked here, so nothing is stopped.

## Decision

`remove` in the scheduler and in Holis does the same steps:

1. No run of it starts from here on, and a launch under way is cancelled. `remove` waits for that
   launch to settle.
2. It finds the runs in progress and asks the agent to stop them, through `agent.stop`.
3. It marks the stopped runs in the history it keeps.
4. It deletes the file or folder, and then the state.

`stopRuns` in `apps/desktop/src/main/stop-runs.ts` holds what the two share. A stop that fails or
has not answered in 30 seconds (`STOP_WAIT_MS`) refuses the removal, unless the agent no longer
lists the session, which means that it ended by itself. The removal is also refused when the
agent cannot say which sessions are live or a launch does not settle in that time.

**What is in progress.** For an automation, a started run without an end in its history, or one
whose session is working or waiting on the person. A run that finished and was left open because a
person was reading it is not stopped while it is idle. Holis keeps no end of a run, so for a Holi
it is any job it recorded, sent or started by an automation, whose session is working or waiting
on the person. An idle session of a Holi stays open.

**What is kept.** A stopped run has `stopped: true`, and in `schedules.json` also an end and a line
that says why. That history goes with the automation or the Holi once it is deleted. The line in
the activity log stays for as long as the app is open, and a Claude Code session stays in the
agent's own history. When a Holi's removal stops a run an automation started, Holis calls
`schedules.runsStopped`, so that the automation's history says stopped and not finished.

**A launch that was cancelled and could not be stopped** is a run of the automation
([ADR 0062](0062-what-comes-once-waits-for-its-start.md)) or, in memory, a job of the Holi. The
removal tries it again and is refused when it still cannot be stopped.

**The question only informs.** It names a run when the renderer knows of one, and says "on this
machine" for a Holi, because a Holi is shared and another machine's runs are not known here. A run
that starts after the question opened is stopped all the same.

## Consequences

Removing takes as long as the agent takes to stop, a second or so for Claude Code. When a removal
is refused after some runs were stopped, those stay stopped. An automation whose delete failed
stays on and starts again at its next time.

Not covered:

- A schedule file deleted or renamed by hand. Its run goes on, and is still closed when its turn
  ends, because the state of the old path stays in `schedules.json`. The new name is off until it
  is turned on, and can then start beside that run.
- A Holi deleted or renamed by hand or by a pull, another machine's removal included. Its runs go
  on and their reports are refused.
- A Claude Code session that Claude Code's listing has not shown yet. A Holi's removal does not see
  it as in progress. Holi reads that listing after each launch, so it takes a listing that failed.
- A job Holi no longer has on record: older than the last 200 of a Holi, or one that could be
  neither recorded nor stopped before Holi was restarted.

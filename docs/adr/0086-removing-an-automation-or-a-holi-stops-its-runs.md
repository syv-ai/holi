# 0086: Removing an automation or a Holi stops its runs

- Status: Proposed; partially superseded by [ADR 0099](0099-run-status-before-acting.md)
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
- What to go by when a stop fails. The session list (`agent.sessions`) answers with the rows of the
  last listing that worked, or with none when there was none, so a caller cannot tell "ended" from
  "not known". Making that list fail would break every screen that shows it. The stop itself
  answers instead, for each run by its recorded id.
- How a run's agent is known when its id is all that was recorded. An agent beside each id would be
  a second list to keep in step in two files. The id says it instead: `j` starts a Holi job's
  (Codex), `r` a Pi run's, and Claude Code's own ids have no letter in front.
- How a person gets past a run that cannot be stopped. A "delete anyway" button would make leaving a
  run going a normal answer. The refusal names the file instead, and deleting it by hand is a
  person's own act.
- How the automation learns that its run was stopped with its Holi. A plugin hears only plugins it
  requires, and automations do not require Holis. Holis calls capabilities instead, as the
  scheduler calls `holis.run`.
- Whether to stop a run when its file goes away outside Holi, by hand or by a pull. The decision is
  about a person who confirmed a question. Nobody was asked here, so nothing is stopped.

## Decision

`remove` in the scheduler and in Holis does the same steps:

1. No run of it starts from here on, and a launch under way is cancelled. `remove` waits for that
   launch to settle.
2. It asks the agent to stop every unfinished run it recorded, through `agent.stopRuns`.
3. It marks the stopped runs in the history it keeps, also when the agent answers after the removal
   was refused for taking too long. A stop the agent itself gave up on is not marked if the run ends
   later.
4. It deletes the file or folder, and then the state.

`stopRunsOfRemoved` in `apps/desktop/src/main/stop-runs.ts` holds the first two steps, the refusal and
one limit of 30 seconds for all of it. The agent's own limits, 20 seconds for a stop and 3 for a
listing by Claude Code, end before that, so its reason is normally the one a person reads.

**What is unfinished.** One rule, `runUnfinished` in `packages/shared`, for both: a run whose end is
not recorded, or whose session is working or waiting on the person. The scheduler records an end,
so a run that finished and was left open because a person was reading it is not stopped while it is
idle. Holis records no end, so every run it recorded that still has a live session is stopped, an
idle one too: an idle session can be paused on background work, and Holi cannot tell it from a
finished one. Stopping a finished one only closes its session.

**What `agent.stopRuns` answers.** For each id one of three:

- `stopped`: the stop was confirmed. A stop already under way, the scheduler closing a finished run
  for example, is waited for and counts.
- `gone`: there is no such session. A Codex or Pi run that this opening of the vault does not hold
  is gone: closing the vault ends those runs, and after a crash the helper that started them does
  ([ADR 0011](0011-physically-owned-process-lifetimes.md)). For Claude Code it takes a listing read
  for this answer. That listing does not show the session as live, or, after a stop that failed,
  names a process that has died. When Claude Code is not found on this machine, a session this
  opening neither started nor listed as live is gone too.
- `failed`: the stop failed or was not confirmed in time and the session may be live, or Claude
  Code did not list its sessions.

`agent.goneRuns` gives the second answer alone, by the same rule and without stopping anything. The
scheduler asks it before it records an end for a run that is missing from the session list, so a
list that was never read ends no run. It waits five seconds at most, and without an answer it asks
again at its next check.

One `failed` run, or no answer within the limit, refuses the removal. The refusal says why, to try
again, and that the file can be deleted by hand, which does not stop the run.

**What is kept.** A stopped run has `stopped: true`, and in `schedules.json` also an end and a line
that says why. That history goes with the automation or the Holi once it is deleted. The line in
the activity log stays for as long as the app is open, and a Claude Code session stays in the
agent's own history. When a Holi's removal stops a run an automation started, Holis calls
`schedules.runsStopping` before and `schedules.runsStopped` after. In between the scheduler records no
end for those runs, because a stopped Codex run is published as failed before its stop
answers. The automation's history then says stopped, and a run that was not stopped keeps the end it
comes to by itself.

**A launch that was cancelled and could not be stopped** is a run of the automation
([ADR 0062](0062-what-comes-once-waits-for-its-start.md)) or, in memory, a job of the Holi. The
removal tries it again and is refused when it still cannot be stopped.

**The question only informs.** It names a run when the renderer knows of one, and says "on this
machine" for a Holi, because a Holi is shared and another machine's runs are not known here. A run
that starts after the question opened is stopped all the same. Once confirmed it can be neither
confirmed again nor cancelled. When the removal ends, the screen moves only if it still shows what
was removed, and a refusal is a toast for a person who has left.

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
- Claude Code is installed and cannot list its sessions, because its agent view is switched off, it
  is too old for the listing, or Holi cannot read a row. An automation with an unfinished Claude
  Code run from before the vault was opened, or a Holi with any Claude Code run on record from
  before then, is refused each time, and deleting the file by hand is the way out. A Pi run recorded
  before Pi's ids got their letter reads as Claude Code's here. Such an automation's run also stays
  without an end, and one that starts on events waits for it.
- Claude Code was removed from this machine, or is not on the path Holi reads, while a session from
  before the vault was opened still runs. It reads as gone.
- An automation's run whose Holi is removed between the launch and the scheduler's record of it. It
  is stopped, and its history can say done or cancelled.
- A job Holi no longer has on record: older than the last 200 of a Holi, or one that could be
  neither recorded nor stopped before Holi was restarted.

# 0076: How its program ended decides a job's outcome

- Status: Proposed
- Date: 2026-12-24

## Context

When the program of a job ends, the host releases the agent's state, copies back what a scoped job
wrote, and records the turn of a job that works in the vault: a commit through the vault's
autosave, then an entry in the turn history. All of it shared five seconds. When recording ran
over them, or failed, a run that had completed became a failed one: its answer was dropped, the
agent plugin's teardown failed, and with it leaving the vault or quitting.

Recording is many short git processes one after another, so its time follows how fast the machine
starts a process. In one trace, at background priority, it was not done after 146 of them.

## Options considered

- Give it more seconds. A slower or busier machine goes over any number, and quitting waits longer.
- Make autosave cheaper: read the repository's state in fewer processes, or drop one of the two
  autosaves at a turn's end. Worth doing for its own sake, but a late or failed record would still
  fail the run, and autosave decides what is committed for every vault.
- Show the run as finished at once and record behind it. Every healthy run would then be listed
  before its changes are, and the next turn would often start inside the previous one's recording.
- Keep waiting the same five seconds for the record, but let neither lateness nor failure change
  the run.

## Decision

The last one. The outcome and the answer are settled when the program ended, its state was released
and its files were copied back. Those steps can still fail the run, since they are its result.
Recording the turn comes after, within what is left of the same five seconds, and answers
`recorded`, `late` or `failed`. The run finishes the same way on each. A Stop during recording drops
queued follow-ups and leaves the outcome as it is.

The turn coordinator owns the recording from there. It does not hold the agent's teardown: leaving
the vault drops a record that is still outstanding, and the commit it waits for stays with the
vault, whose own close waits for a running commit and saves what is left.

The end of the turn is told once: when it is recorded, or when the job stops waiting.

A turn that starts while an earlier one is unrecorded:

- In the same session, it takes over the earlier turn's start, and the earlier record is dropped.
  One range then covers both.
- In another session, it is marked overlapped when the working tree differs from `HEAD` at its
  start. The earlier turn is marked too when its recording is still running. Git cannot tell their
  edits apart.

A completed run that may write and whose record failed says so in its `message`.

## Consequences

A run can be finished before its changes are in the turn history, and they may never be there. The
files are in the vault either way, and autosave commits them.

A run whose recording fails after the job stopped waiting says nothing about it; it is in the log.

Pi's background runs and jobs on Windows keep their own finalization, and native sessions keep
failing teardown on a lost record.

See [agent sessions](../features/agent-sessions.md) and [architecture](../architecture.md).

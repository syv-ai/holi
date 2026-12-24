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
queued follow-ups and leaves the outcome as it is, and the job takes a follow-up afterwards.

The turn coordinator owns the recording from there. Leaving the vault stops a job that is
still running and lets one that is recording use up its five seconds, then drops a record that is
still outstanding and asks for no further commit for it. It waits only for a history write that has begun, since one that
ran on could recreate the folder of a removed vault. A commit the record had already asked for is
left to the vault, which waits for its running commit before it closes. That commit may still be
queued behind another one, and then runs its own round first.

The end of the turn is told once: when it is recorded, or when the job stops waiting.

A turn that starts while an earlier one is unrecorded:

- In the same session, when the earlier record is late, it takes over the earlier turn's start and
  its overlapped mark, and the earlier record is dropped. One range then covers both. If the new
  turn is dropped, for example because its program never started, the range is still recorded from
  the earlier start. An earlier record whose history write
  has begun is kept, and the new turn starts from `HEAD`.
- In the same session, when the earlier record failed, it starts from `HEAD`. What autosave has
  committed by then belongs to no turn.
- In another session, it is marked overlapped when the working tree differs from `HEAD` at its
  start, since Git cannot tell their edits apart. An earlier turn that is still being recorded is
  marked too, unless the new one started on a clean tree and the earlier range ends at the commit
  it started from. A failed record can mark only the first turn that starts after it, in any
  session.

## Consequences

A run can be finished before its changes are in the turn history, and they may never be there. The
files are in the vault either way, and autosave commits them.

A completed run says nothing about a record that was late or failed; it is in the log. Nowhere in the
app shows a completed job's `message`, so naming it there would have told nobody.

A slow commit makes quitting or removing the vault take as long as the commit does, and then it
goes through. A commit that never returns holds it without a limit or a message, whether or not a
job asked for it. A limit there belongs to the vault, for every commit: the plugin host keeps a
failed teardown, so one set here would make every later quit fail too, even once the commit is done.

Pi's background runs keep their own finalization, and so do jobs on Windows, which wait for their
record without a limit. Native sessions keep failing teardown on a lost record.

See [agent sessions](../features/agent-sessions.md) and [architecture](../architecture.md).

# 0088: Sync runs in rounds while a session waits

- Status: Accepted. [#1632](https://github.com/syv-ai/holi/issues/1632) revises the
  file trigger rule below: matching saves in Holi’s editors also start a follow-up.
- Date: 2026-12-25

## Context

The first agent turn to start in a vault pauses its sync and the last one to end resumes it, so
that a commit or a pull does not land in the middle of what an agent is writing. A turn ends on
Claude Code's `Stop` hook, on two idle readings of its session listing, when its process goes, or
on a ten minute cap that exists for an end that never arrives.

A session that asks for permission is still in its turn. With nobody there to answer, autosave,
pull and push stayed paused for the whole vault until the cap
([#1608](https://github.com/syv-ai/holi/issues/1608)). After the cap nothing opened a turn again.
When the person said yes later, the session wrote while sync ran and its edits were in no turn
record. An automation settles which files its own run wrote by the end of the run's last recorded
turn, so it took those late writes for somebody else's and started again on them. A session that
worked for more than ten minutes had the same second half.

What Claude Code says was checked with the real CLI (2.1.358) against a stand-in model. An allowed
command wrote 34 ms after the answer in one run. The session listing can say `busy` so briefly
between two prompts that no reading catches it. The `PermissionRequest` hook fired with each prompt
and `PostToolUse` after the tool had run, and the hooks documentation names nothing in between. So
nothing found can tell Holi that a session goes on before it writes.

## Options considered

- **Give sync back during the wait and take it again when the session goes on.** It needs a signal
  before the write, and there is none. With several prompts in a row, writes landed outside every
  turn.
- **The same, corrected afterwards from `PostToolUse`.** It starts a process at every tool call, and
  an autosave or a pull may already have committed the file by then.
- **Keep the pause and only open a turn again after the cap.** Safe, but a waiting session still
  keeps the vault from syncing for ten minutes.
- **Keep the pause and sync in short rounds after ten minutes.** Half-done work goes out later, and
  a waiting session still stops sync for ten minutes.
- **Keep the pause and sync in short rounds after 30 seconds.** The turn never closes, so a late
  signal costs no record. Sync is up to a minute behind instead of live. The owner chose this.

To know when a wait starts, the listing alone is not enough: a missed `busy` makes several prompts
look like one long wait. `PermissionRequest` marks each prompt, runs only when there is one, and does
not hold up the agent when it is asynchronous. In the vault's shipped hooks it would reach existing
vaults only through `holi skills update`. In the settings of the vault's config directory, which Holi
writes at each open, it reaches all of them.

## Decision

Decided by the owner:

- A session that waits stays in its turn, and sync stays paused. When every open turn has waited for
  30 seconds since its newest prompt, Holi runs one round under the pause: a commit, a pull and a
  push. It repeats each minute while they wait.
- The same rounds run for sessions that have worked for ten minutes.
- A round takes everything in the vault that sync would take, half-done work too.
- This covers every Claude Code session, also one with its terminal open.

How it is built:

- Holi reads the listing afresh before each round. If the reading fails, or another session is at
  work, there is no round. A session that starts while a round runs does not stop it. Its record
  starts at its own start and is split like the others if the round merges.
- The commit comes before the merge, and Holi commits nothing while it fetches and merges. A file
  written in that time stays uncommitted and belongs to the turn.
- A round that brought something in splits the record of every open turn: one record up to the merge
  and the next from after it. The later one names the range that came in (`incoming`), and the log
  keeps it also when the turn changed nothing.
- The end of the last turn calls the round off, and so does an answer. A round that is still fetching
  merges nothing, though the `git fetch` it started runs on by itself. One that is already committing
  or merging finishes first. Sync resumes and the turn is recorded after that. Ten minutes calls a
  round off in the same way, so it ends a fetch that hangs, not a commit hook that does.
- Leaving the vault, the agent waits five seconds for a round that is finishing and then gives up on
  its records: the turns in that round get none of what they did since sync last brought something
  in. Closing the vault itself still waits for the commit the round is making, as for any other
  commit, so a commit hook that never returns holds the leave. Failing
  the leave instead would keep the vault from opening again until Holi restarts. When a turn has just
  ended on its `Stop` hook, the leave waits for the round to finish and the turn is recorded, as it
  already waits for the commit that settles a turn.
- The push starts as soon as the pull is done, before the records are split, and nobody waits for it.
  It touches no file.
- A round runs only while the agent's pause is the only one.
- The cap releases a session that Holi has not seen waiting, or at work in a live process, for ten
  minutes. A session that goes on after a wait has its full ten minutes of quiet again.
- A session the listing reads as waiting that has no turn gets one.
- Codex jobs and Pi runs ask nobody and get no rounds. A session of another agent in a terminal keeps
  the cap as it was.

Not decided, and kept to the smallest behaviour that is true:

- What **Review last turn** shows when a round brought something in. It shows the last part that
  changed something, so earlier work of that turn is recorded but not offered.
- Which files start an automation again. Everything that changed during its run counts as the run's
  own, except a file that a round brought in and that did not change after.

## Consequences

- Work a session has half done is committed and pushed while its question is open. A `git commit` it
  asked to run can then find nothing left to commit.
- A pull while the question is open can change a file the session has read. The cap allowed that after
  ten minutes; it can now happen after 30 seconds. It can also happen while a session works, once it
  has worked for ten minutes.
- A file half written as a round commits can be committed in two parts, both in the turn.
- After the ten minutes sync is up to a minute behind while a session works on, where it ran live
  before. In return its edits are recorded, with the exceptions named here.
- A file somebody puts in on this machine during a run counts as the run's, however long the run
  takes. Before, that ended at the cap.
- A subagent that writes while its session waits writes inside the turn.
- What an agent writes to a conflicted file in the moment between a merge that stops and Holi backing
  out of it is lost, since `git merge --abort` puts the old text back. The gap is a few git calls. It
  was there before for a pull after the cap or beside a person typing; a round can now meet it when an
  answer comes in that moment, or while a session works past its ten minutes.
- A commit a session makes itself in the few git calls between a round reading `HEAD` and merging
  counts as brought in: undo passes over it, and an automation can start on it.
- The log holds 50 records and a round that brings something in adds one or more. A run with many of
  them can lose its oldest parts, or the note of a file sync brought in.
- A session that starts while a round commits can get another session's work in its own record, as two
  sessions that overlap could before. The record says so (`overlapped`).
- A conflict met in a round is backed out, and no later round commits, pulls or pushes until the pause
  ends. Only then does the status show it. The alert for failing sync still comes after fifteen
  minutes.
- When the listing cannot be read for ten minutes, the session is released as before, and what it then
  writes is in no record until it waits or starts a turn.

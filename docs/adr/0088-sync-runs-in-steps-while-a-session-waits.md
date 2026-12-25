# 0088: Sync runs in steps while a session waits

- Status: Proposed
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
between two prompts that no reading catches it. No hook fires between the answer and the tool:
`PermissionRequest` comes with the prompt and `PostToolUse` after the tool has run. So nothing can
tell Holi that a session goes on before it writes.

## Options considered

- **Give sync back during the wait and take it again when the session goes on.** It needs a signal
  before the write, and there is none. With several prompts in a row, writes landed outside every
  turn.
- **The same, corrected afterwards from `PostToolUse`.** It starts a process at every tool call, and
  an autosave or a pull may already have committed the file by then.
- **Keep the pause and only open a turn again after the cap.** Safe, but a waiting session still
  keeps the vault from syncing for ten minutes.
- **Keep the pause and let sync through in short steps.** The turn never closes, so a late signal
  costs nothing. Sync is up to a minute behind instead of live. Chosen.
- **When the wait starts.** From the listing alone, a missed `busy` makes several prompts look like
  one long wait. `PermissionRequest` marks each prompt, runs only when there is one, and does not
  hold up the agent when it is asynchronous. In the vault's shipped hooks it would reach existing
  vaults only through `holi skills update`; in the settings of the vault's config directory, which
  Holi writes at each open, it reaches all of them.

## Decision

- A session that waits stays in its turn, and sync stays paused. When every open turn has waited for
  30 seconds since its newest prompt, Holi runs one step under the pause: a commit, a pull and a
  push. It repeats each minute while they wait.
- Each step is preceded by a fresh reading of the listing. A failed reading, or one that says
  anything else, runs no step.
- The commit of a step comes before its merge, and nothing is committed while it fetches and merges.
  A file written in that time stays uncommitted and belongs to the turn.
- Only a step that brought something in splits the turn's record: one record up to the merge, and the
  next from after it, which names the range that came in (`incoming`). A step runs only while the
  agent's pause is the only one.
- At the ten minute cap, a session that a fresh listing shows at work, in a live process, stays in its
  turn and the same steps begin. One that the listing does not confirm is released, as before. A
  confirmed wait starts the ten minutes again.
- A session the listing reads as waiting that has no turn gets one.
- An automation counts everything that changed during its run as the run's own, except a file that a
  step brought in and that did not change after.
- When the turn log is full, the session with the most records loses its oldest.
- Codex jobs and Pi runs ask nobody and have no step. Sessions of other agents in a terminal keep the
  cap as it was.

## Consequences

- Work a session has half done is committed and pushed while its question is open. A `git commit` it
  asked to run can then find nothing left to commit.
- A pull while the question is open can change a file the session has read. The cap allowed that after
  ten minutes; it can now happen after 30 seconds.
- An answer can arrive while a step runs. A file half written at that moment can be committed in two
  parts, both in the turn.
- After the ten minutes sync is up to a minute behind while a session works on, where it ran live
  before. In return its edits are recorded.
- **Review last turn** shows the last record that changed something, so after a pull brought something
  in it shows only the work since then.
- A file somebody puts in on this machine during a run counts as the run's, however long the run
  takes. Before, that ended at the cap.
- A subagent that writes while its session waits writes inside the turn.
- A merge conflict met in a step is shown when the pause ends, and until then steps only commit.
- When the listing cannot be read for ten minutes, the session is released as before, and what it then
  writes is in no record until it waits or starts a turn.

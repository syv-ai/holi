# 0088: A waiting session gives sync back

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

What Claude Code says was checked with the real CLI (2.1.358) against a stand-in model. After an
answer the listing read `busy` within 0.3 seconds, before the allowed command wrote. No hook fires
between the answer and the tool: `PostToolUse` comes after the tool has run. A refused prompt goes
straight to `idle`, with no `Stop`.

## Options considered

- **The signal.** `PermissionRequest` and `PostToolUse` hooks would start a process at every tool
  call, still say nothing before the allowed write, and reach only vaults whose settings get them.
  The session listing already says `waiting` and `busy`, Holi already reads it on every change, and
  it needs nothing in the vault. Terminal text is never read for state.
- **When to give sync back.** At once would commit and split the turn at every prompt a person
  answers in a few seconds. After a grace, a prompt that is answered promptly changes nothing.
- **Only sessions nobody watches.** An open terminal does not mean that a person is in front of it,
  and a person who left has the same paused vault. One rule with a grace serves both.
- **What the record says after a wait.** Keeping the first half's base would show the turn in one
  review, along with everything pulled while the question was open, and rejecting a hunk could then
  undo a colleague's work. Two records each hold only their own part.
- **Telling an automation's own writes apart.** Counting the whole wait as the run's time would drop
  every file that came in while the question was open, and sync now brings such files in. Letting
  the record carry the wait keeps both answers right.
- **A session that works past the cap.** Opening a new turn at once would keep sync paused for as
  long as it works, with no pull or push in between, which is worse for the vault than today.
  Leaving gaps for sync needs a schedule of its own. Neither was built.

## Decision

- A turn whose session the listing reads as `waiting` for 30 seconds leaves the working set. What it
  changed is committed and recorded as any turn's, and sync resumes unless another turn is open.
- That is not the end of the turn. `turn-end` is announced when the session stops, or reads idle
  twice, and the cap no longer announces it either.
- When the listing reads the session `busy`, a new turn opens. A second such reading does nothing.
  A session that stops or goes idle before it was seen busy gets its record all the same.
- The new turn's record carries `waited`, from when sync was given back to five seconds before the
  session was seen going on, since the listing is read late and the first write may come before it.
- An automation counts a file as its run's own when it changed between the run's start and the end of
  its last turn, outside those waits. A run stopped while it waits is settled up to its wait.
- The rule is for Claude Code sessions, which are the runs that can wait. A Codex job is refused by
  its sandbox and asks nobody, and a Pi run has no prompts. Sessions of other agents in a terminal
  keep the cap.
- The cap stays as it was for a session that works on: sync comes back and stays.

## Consequences

- Work a session has half done is committed, and can be pushed, while its question is open. The cap
  did the same after ten minutes.
- A pull while the question is open can change a file the session has read. That could happen after
  ten minutes before, and can now happen after 30 seconds. Claude Code's edit tools refuse a file
  that changed since it was read. A shell command it runs does not look.
- **Review last turn** shows a session's changes since it last went on. The part before is its own
  record, which the review does not offer.
- In the moment between the answer and the listing being read, sync is not paused. An autosave
  waits for three quiet seconds, so the first write is normally still uncommitted when the turn opens
  and is in its record. A pull that lands in that moment can commit it first.
- A file somebody else changes in the last five seconds of a wait counts as the run's own and does
  not start its automation.
- A session can read `waiting` while a subagent of it still writes. Those writes happen with sync
  running, and an automation may take them for somebody else's.
- Edits after the cap are in no turn record until the session's next turn or wait. An automation no
  longer starts again on them: with no record of the run's last turn it counts every file that
  changed while the run was open as the run's, and drops what others added in that time.
- If the listing never says that the session went on, nothing opens a turn, and the session writes
  with sync running until it stops, as after the cap.

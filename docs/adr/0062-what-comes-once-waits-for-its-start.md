# 0062: What comes once waits for its start

- Status: Superseded in part by [ADR 0098](0098-machine-approvals-and-event-delivery.md)
- Date: 2026-12-22

## Context

[ADR 0057](0057-one-rule-holds-an-automations-starts-apart.md) made the start of a run
(`fire`) the one place that decides whether an automation may start, and kept a batch of
events waiting when that start is refused. An automation still lost things it was asked to
run for ([#1434](https://github.com/syv-ai/holi/issues/1434)):

- A batch whose launch failed. The batch was taken from the router right before the launch,
  so a launch that did not start a session left a failed record naming the first few events
  and nothing to try again with.
- A task or calendar moment found before Holi quit. The router finds a moment by comparing
  what a source says is upcoming with a watermark per source, kept in `schedules.json`
  (`momentsSince`). The watermark moved at the check that found the moment, while the batch
  the moment went into stayed in memory: for a minute at least, and since ADR 0057 for as
  long as a working run or the floor holds the start. Quit in that time and the next launch
  read a watermark past the moment.
- A one-off `at` time that came due behind a working run or inside the floor. It was
  recorded as skipped like a `cron` moment, and `lastRun` moved past it. It is the
  automation's only time, so it never ran.
- The newest missed moment after a long absence. A `catch-up` window is judged against the
  newest moment that came due since the last check. That moment was found by walking
  forward from the last check, at most 5,000 moments. An automation for every five minutes
  that had been closed for 20 days was judged by a moment more than two days old, and
  skipped with a moment a few minutes old in hand.

The first three share a cause. A `cron` moment comes round again, so skipping one costs one
run. A batch of events and an `at` time come once.

## Options considered

- A batch whose launch failed: leave it as it was, put it back, or take it later. Leaving
  it means the person reads the failed record and starts a run by hand, which is told
  nothing of the events. Putting a batch back was turned down in ADR 0057, for reasons that
  still hold. Taking it later needs no putting back: `fire` reads the batch for the run's
  first line, and the batch is removed once a run has started.
- How soon a batch is tried again. At every check is a launch every 30 seconds for as long
  as the fault lasts. That is a failed record each time when the agent cannot start, and a
  session started and stopped each time when the session starts and cannot be kept. Holding
  the next try to the floor makes it once in five minutes, with no second rule: it is one
  more case in `refusalOf`.
- Where the time of the last try is kept: in the failed record, or in memory. A record
  covers only a launch that answered that it failed. A launch that started a session whose
  record could not be written leaves no record, and the file may be the thing that is
  broken. The batch itself is in memory, so the time of its last launch is too.
- A session that launched, could not be kept and could not be stopped: launch again, or
  take it for the run. Launching again leaves one more session running at every try, each
  told the same events and none in Run history. The session got the run's first line and is
  working, so it is the run: the batch is its, and its record is written when the file can
  be.
- Moments across a restart: keep the batch in `schedules.json`, or move the watermark
  later. A stored batch would keep file and mail events over a restart too. It puts paths,
  thread ids and senders in that file, and it has to be loaded back, merged with what is
  heard and discarded when the approval changes. Moving a source's watermark only while no
  moment of that source is waiting needs none of that, and finds a moment again for as long
  as its source still names it.
- Which held events keep a watermark back: anything held, or a moment of that source. A
  mail or a file can wait for hours behind a working run. Holding every watermark back for
  it would find a moment that already ran once more after a restart.
- An `at` time that is refused: skip it, or ask again. ADR 0057 skips a refused moment for
  three reasons, and none of them holds for an `at` time. It needs no new state, because
  `lastRun` left where it is keeps the time due. It has no later times to push back. And a
  `catch-up` window that judges it late is what the window is for.
- The newest missed moment: walk back from now, walk forward from closer to now, or bisect.
  A walk back is a second copy of the walk in `packages/shared/src/cron.ts`, which has
  faults of its own on the nights the clock changes
  ([#1469](https://github.com/syv-ai/holi/issues/1469)). A forward walk is as long as the
  moments it passes, and a `cron` for every five minutes of half the year passes tens of
  thousands of them. Whether a line has a moment between some time and now changes once as
  that time moves forward, except in the hour a clock change repeats, where the walk answers
  a question with a time before it. So halving finds the newest moment with the one walk
  there is, as long as an answer that does not move forward is not taken for an answer.

## Decision

A start that is asked about again writes nothing when `refusalOf` refuses it. That was true
of an event start and is now true of an `at` time as well: no record, no `lastRun`, and the
time is still due at the next check. It then starts at the first check that is not refused,
unless the automation's `catch-up` window has passed, in which case it is skipped with a
record, or a Run now started in the meantime, which moves `lastRun` past the time. A refused
`holi schedules run` on such an automation is recorded as before.

Whether a waiting `at` time may still run is the question of [ADR
0054](0054-a-moment-found-within-a-grace-is-on-time.md), and it wins: it is asked at every
check before the start and again at admission. With `catch-up: none` a waiting time has that
rule's one minute, and none across a sleep or a new attachment. After that it is skipped
with a record.

`fire` reads the batch (`batch` on the router, which changes nothing) where it used to take
it. The check removes what the run was told (`started`) only when `fire` answers with a
started record. Whatever was heard for the same automation while the launch was under way
stays held, and so does a newer version of a file the run was told about.

`fire` notes in memory when it launches for a batch, at its admission time, and forgets it
when a run has started, when the automation is turned on again or removed, and when the
vault is closed. For an event start, `refusalOf` measures the floor from that launch as well
as from the previous start, each time it asks. So a batch whose launch failed, whose session
was stopped because the approval could not be read again, or whose record could not be
written, is launched again no sooner than five minutes later. Nothing changes for a clock
moment or a Run now, and a run whose session failed later holds no start of any kind.

A held batch and the time of its last launch stay in memory across a sleep. No check starts
anything while the machine sleeps. The first check after the wake asks about the batch as
any check does, so events heard before a sleep start a run after it: an event start has no
`catch-up` setting to judge it late.

A session that could not be kept and then could not be stopped is the run that started.
`fire` answers with its started record, so the batch is removed, and keeps the record in
memory, with its admission time and, for a clock run, the occurrence it was started for
(`scheduledAt`). While it waits there it counts as a run of the automation wherever the
stored state is read: the summary shows it with its session, the next start is asked against
it, the next clock moment is looked for from it, and what the run writes is set aside as its
own. It is written at the next check, start or close of a run that can write it, one write
at a time, and a start that cannot write it does not launch. From then on the run is in Run
history and is closed like any other. The record is dropped when its automation is removed
or its file is gone at the time it would be written, and none is kept for a vault that was
closed while the session launched.

The watermark of a task or calendar source is written to `schedules.json` at a check that
ends with no moment of that source held for the automation, after the start that check
made. Mail and file events that are held do not keep it back.

`latestDueRun`, beside `dueRun` in `packages/shared/src/schedule.ts`, finds the newest
moment between the last check and now. For each `cron` line that has a moment in that time
it halves the time between the newest moment found and now, asking the walk for the next
moment after the middle, until less than a minute is left. An answer at or before its
question means the middle fell in a repeated hour. From that answer it walks forward to the
middle, which is at most the line's moments of one hour, and goes on from what it finds. Its
answer is the one a walk from the last check ends on, on the nights the clock changes too.

A waiting `at` time stays the automation's next run in its summary until it has started or
been skipped.

## Consequences

An automation whose launch keeps failing tries its batch again every five minutes, with a
failed record each time, for as long as it stays on. An automation with a `cron` for every
five minutes already does that. A Holi's launch can answer that it failed after its session
got the run's first line and could not be stopped; that too is tried again every five
minutes.

While the state file cannot be written, or the approval cannot be read again after each
launch, a batch starts a session every five minutes and an attempt is made to stop each. A
clock moment in the same place is still launched at every check.

The time of a batch's last launch is in memory. After a restart the batch is gone with it,
and a moment found again waits its minute and is launched.

The record of a session that could not be stopped is in memory until it is written. If Holi
quits or the vault is switched before that, the session runs on with no record, as it did
before this decision. Deleting its automation stops the session first, or is refused
([ADR 0086](0086-removing-an-automation-or-a-holi-stops-its-runs.md)). A Run now while the record cannot be written fails
with the store's own error, as any start that cannot be recorded does.

A moment can still start two runs in one case: the run's record and the watermark are two
writes in the same check, a few milliseconds apart, and a quit between them finds the
moment again at the next launch.

Still lost:

- A file or mail event held in memory when Holi quits. File events come from comparing two
  scans, and nothing says them again.
- A moment held when Holi quits whose source no longer names it afterwards. A calendar
  event is named until an hour after its start, and a task moment is looked for up to 24
  hours back. A calendar event that waited two hours behind a run is gone after a restart.
- A batch held for an automation that a check finds turned off, changed, deleted or with its
  account disconnected. The router forgets everything about an automation it is not asked to
  keep. Turning an automation on starts its watermarks afresh, as before.
- An `at` time whose launch failed. It leaves a failed record and `lastRun` moves past it.
- An `at` time that a Run now from the app overtakes: the run it starts moves `lastRun`
  past the time.

An `at` time that is waiting leaves nothing in Run history, like a waiting batch. Without a
`catch-up` window it waits for as long as the run in its way takes.

A time that falls in the hour a clock change skips, and the times of the hour it repeats,
are not part of this decision. They belong to the walk in `cron.ts`. On the night the clock
goes back that walk passes over the second pass of the repeated hour, and answers a question
asked inside it with a time before it. `latestDueRun` ends where that walk ends, so a time
in the second pass is not found, as before this decision.
[ADR 0075](0075-a-cron-line-has-one-set-of-moments-over-a-clock-change.md) has since settled
both: the walk always moves forward, and `latestDueRun` no longer walks inside a repeated hour.

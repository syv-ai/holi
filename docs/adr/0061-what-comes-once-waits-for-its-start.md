# 0061: What comes once waits for its start

- Status: Proposed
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
  first line, and the batch is removed once a run has started and its record is written.
- How soon a failed launch is tried again. At every check is a failed record and a work log
  line every 30 seconds for as long as the agent cannot start. Counting the failed event
  launch as a start for the floor makes it once in five minutes, with no second rule: it is
  one more case in `refusalOf`.
- Whether a failed launch counts for every start. Only an event start is tried again, so
  only an event start is held by it, and only by a failed event launch. Everything else
  about what counts as the previous start stays as ADR 0057 decided.
- Moments across a restart: keep the batch in `schedules.json`, or move the watermark
  later. A stored batch would keep file and mail events over a restart too. It puts paths,
  thread ids and senders in that file, and it has to be loaded back, merged with what is
  heard and discarded when the approval changes. A task or calendar source says its moments
  again after a restart, so for moments the watermark is enough: it moves only at a check
  that leaves no batch waiting.
- An `at` time that is refused: skip it, or ask again. ADR 0057 skips a refused moment for
  three reasons, and none of them holds for an `at` time. It needs no new state, because
  `lastRun` left where it is keeps the time due. It has no later times to push back. And a
  `catch-up` window that judges it late is what the window is for.
- The newest missed moment: walk back from now, or search forward from closer to now. A
  walk back is a second copy of the walk in `packages/shared/src/cron.ts`, which has faults
  of its own on the nights the clock changes
  ([#1469](https://github.com/syv-ai/holi/issues/1469)). The search uses the one walk there
  is: it looks at the last hour, and doubles how far back it looks until it finds a moment
  or reaches the last check.

## Decision

A start that is asked about again writes nothing when `refusalOf` refuses it. That was true
of an event start and is now true of an `at` time as well: no record, no `lastRun`, and the
time is still due at the next check. It runs at the first check that finds the automation
free, or is skipped with a record once it is later than the automation's `catch-up` window.

`fire` reads the batch (`batch` on the router) where it used to take it. The check removes
what the run was told (`started`) only when `fire` answers with a started record, which
means the record is written. Whatever was heard for the same automation while the launch
was under way stays held, and so does a newer version of a file the run was told about.

For an event start, `refusalOf` measures the floor from the latest start or failed event
launch, whichever is newer (`latestTried`). A failed launch is a failed record without a
session. A run whose session failed later still does not count, and for a clock moment or a
Run now nothing changes.

The watermark of a task or calendar source is written to `schedules.json` only at a check
that ends with no batch held for the automation, after the start that check made.

`latestDue` searches the last hour before now, then twice as far back each time, and stops
at the first span that holds a moment or reaches the last check.

## Consequences

An automation whose launch keeps failing tries its batch again every five minutes, with a
failed record and a work log line each time, for as long as it stays on. An automation with
a `cron` for every five minutes already does that.

A start that launched a session and then could not keep it, because the record could not be
written or the approval could not be read again, stops that session and keeps the batch.
The next check launches again. While the fault lasts that is a session started and stopped
at every check, which is what a clock moment already does in the same place.

A moment can start two runs. The run's record and the watermark are two writes, so a quit
between them finds the moment again at the next launch. So does a restart after a run that
left something held: the watermark stays where it was until a check ends with nothing held.

Still lost:

- A file or mail event held in memory when Holi quits. File events come from comparing two
  scans, and nothing says them again.
- A batch held for an automation that is not routed at some check, because it was turned
  off or changed, or because its Google connections could not be read at that check. The
  router forgets everything about an automation it is not asked to keep. After a check
  that could not read the connections, the moments are found again and the file and mail
  events are not. Turning an automation on starts its watermarks afresh, as before.
- An `at` time whose launch failed. It leaves a failed record and `lastRun` moves past it.

An `at` time that is waiting shows nothing in Run history, like a waiting batch. Without a
`catch-up` window it waits for as long as the run in its way takes.

A time that falls in the hour a clock change skips, and the times of the hour it repeats,
are not part of this decision. They belong to the walk in `cron.ts`.

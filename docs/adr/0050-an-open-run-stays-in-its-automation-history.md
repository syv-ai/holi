# 0050: An open run stays in its automation's history

- Status: Proposed
- Date: 2026-12-22

## Context

An automation holds at most one live session: a moment that comes due while the previous run is
working or waiting on the person is skipped, not started on top of it. The scheduler finds that
previous run in one place, the schedule's run history in `userData/schedules.json`: the newest
record whose outcome is `started`.

The history kept its newest 20 records of any kind. Every skipped moment wrote a record, so a run
that waited on a permission prompt through 20 moments was pushed out of its own history. The next
moment found no previous run and started a second session beside the first
([#1431](https://github.com/syv-ai/holi/issues/1431)). A schedule whose moments were missed by
more than its catch-up window lost its run the same way.

`schedules.json` is on the machines of people who use Holi today, and a machine can go back to an
older build.

## Options considered

- Where the previous run lives: a field of its own beside `runs`, or the history with a trimming
  rule that never drops it. A field is a second copy of the job id, start and finish times that
  every writer must keep equal to the record, and a file written before the field existed has
  none.
- What the pinned record costs: one record over the limit, or the oldest other record's place.
- Moments skipped behind one held run: a record per moment, or one record. One record per moment
  fills Run history with the same line and pushes out the runs a person opens it to see.
- Which moment the one record shows: the first skipped or the newest. The first says when the
  hold began, which the held run's own record already says. The newest says the automation is
  still being held now.
- Whether the one record says how many moments it stands for: without a count, one skipped moment
  and forty read the same. A count is a new field in `schedules.json` and is only worth having
  once Run history shows it. The automations views are behind a flag and due a redesign, so the
  count is left for that redesign.

## Decision

The history keeps a schedule's newest 20 records, and its latest started record is always one of
them (`keepRuns`). When that record is older than the other 20 it takes the place of the oldest
of them, so a history never holds more than 20. The pin is on the latest started record whether
or not it has finished: the scheduler also reads it for when the previous run began. One function,
`latestStarted`, is that rule for the trimmer and for every reader.

A skipped record that repeats the record at the top of the history (same trigger, same reason)
replaces it (`addRun`), so the one record carries the newest skipped moment in `at` and nothing
says how many moments it stands for. Only skips recorded when a run is asked for collapse. A
moment missed by more than its catch-up window is still a record of its own, since each is a
separate day a person may look for.

Nothing in the format of `schedules.json` changes: no field is added and a record has the shape
it had. Both directions load:

- An older build reads a file this build wrote as it reads its own. Its skips are again one
  record per moment, and it can again trim an open run out.
- This build reads an older file as it is. Twenty separate skip records stay until newer records
  push them out; the next repeated skip replaces the newest of them.

## Consequences

A run that is held through any number of moments is still found, and Run history shows it with
one line above it for the moments skipped since, dated at the newest of them. How many moments
that line stands for is not recorded.

This closes only the history cause of #1431. The scheduler still judges whether the previous run
is live from the agent's session list, and when that list is missing a run that is in fact live,
a run on top is still possible. That is
[#1446](https://github.com/syv-ai/holi/issues/1446) and is not changed here.

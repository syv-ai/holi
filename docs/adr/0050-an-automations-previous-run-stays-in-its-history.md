# 0050: An automation's previous run stays in its history

- Status: Proposed; partially superseded by [ADR 0099](0099-run-status-before-acting.md)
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
`latestStarted`, is that rule for the trimmer and everywhere the scheduler judges the previous
run. The `live` field of a schedule's summary is not one of those places: it is found from the
newest record with a job id, which after a run that failed is another record, and nothing reads
it today.

A record is added in one of two ways, and the name says which. `addRunMergingRepeatedSkip` is for
the outcome of a run that was asked for: a skipped record that repeats the record at the top of
the history (both skipped, same trigger, same reason) replaces it. `addRun` adds a record of its
own every time and is for moments missed by more than the catch-up window.

The one record for repeated skips is dated at the newest skipped moment and nothing says how many
moments it stands for. When several moments came due between two checks, after sleep for one, the
newest of them is the date, not the first that was missed.

Moments missed by more than the catch-up window do not merge. They are one record per check that
found any, dated at the latest missed moment, however many moments passed since the check before.

Nothing in the format of `schedules.json` changes: no field is added and a record has the shape
it had. Both directions load:

- An older build reads a file this build wrote as it reads its own. Its skips are again one
  record per moment, and it can again trim a previous run out.
- This build reads an older file as it is. Twenty separate skip records stay until newer records
  push them out; the next repeated skip replaces the newest of them.

## Consequences

A run that is held through any number of moments is still found by its record. While the trigger
and the reason stay the same, Run history shows one line above it for the moments skipped since,
dated at the newest of them, and how many moments that line stands for is not recorded. A run
that goes back and forth between working and waiting on the person gets a line each time the
reason changes, and those can fill the rest of the history.

A history that has already lost its started record is not repaired. A file an older build left
with twenty skips and no started record reads as a schedule with no previous run, and the next
moment starts a run beside the one still live. The same holds for a machine that went back to an
older build, lost the record there, and came forward again.

This closes only the history cause of
[#1431](https://github.com/syv-ai/holi/issues/1431). The scheduler still judges whether the
previous run is live from the agent's session list, and a run on top is still possible in two
cases, neither of which this changes:

- The list has not arrived yet. The automations plugin starts with an empty list, asks
  `agent.sessions` once, ignores a failed answer, and the first check runs five seconds after the
  vault is attached. A check before the first listing reads a working run as gone. This is the
  second cause named in #1431.
- The list was read and is stale, or could not be read, and so misses a run that is live.

Both are recorded in [#1446](https://github.com/syv-ai/holi/issues/1446).

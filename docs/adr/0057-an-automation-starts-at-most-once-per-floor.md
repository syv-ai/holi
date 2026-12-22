# 0057: An automation starts at most once in five minutes, whatever starts it

- Status: Proposed
- Date: 2026-12-22

## Context

An automation is meant to run no more often than every five minutes
(`MIN_SCHEDULE_GAP_MINUTES`). Nothing enforced that as one rule. Two places each held a part of
it:

- The parser (`parseScheduleFile`) refuses a `cron` line whose own times of day are closer than
  the floor. It looks at one line at a time.
- The trigger router (`due`) holds a batch of events until the floor has passed since the
  automation's previous start.

The check that starts runs on a clock had no floor at all, and neither did Run now. So an
automation could start a minute after its previous start
([#1432](https://github.com/syv-ai/holi/issues/1432)):

- A list of `cron` lines, each fine alone, with times a minute apart: `0 9 * * *`, `1 9 * * *`,
  `2 9 * * *` ran at 09:00, 09:01 and 09:02.
- An automation with a `cron` and an `on`: a clock moment ran a minute after an event run.
- A `catch-up` run made on wake for a missed moment, followed by the next moment.
- An `at` time beside an `on`, the same way as a `cron` beside one.
- Run now, from the app or from `holi schedules run`, right after any run.

A file holds one `at` or a list of `cron` lines, never both and never two `at` times, so those
two cases do not exist.

A moment that comes due while the previous run is still working or waiting on the person was
already skipped, with a record in Run history
([ADR 0050](0050-an-automations-previous-run-stays-in-its-history.md)). The floor only matters
once that run has gone idle.

## Options considered

- Where the rule is enforced: when the file is parsed, or when a run is about to start. A parser
  sees the clock times of one file. It cannot see an event, a run made up on wake, or Run now. The
  start of a run is the one place every cause passes through (`fire` in the scheduler).
- Refuse a list of `cron` lines at parse time as well. It can be exact and cheap: for each pair
  of lines, find times of day closer than the floor (across midnight too), then look for a date
  both lines accept, over the 28 years in which every month, day and weekday combination comes
  round. A check that ignores the day fields is not exact: weekdays at 09:00 with Saturdays at
  09:02 is a fine automation. The exact check was left out. It adds nothing the run-time rule
  does not hold, and it turns a file that runs today, a little less often than written, into one
  that does not run at all until someone edits it.
- Skip the moment or run it later. Running it once the floor has passed loses nothing, but a
  moment held for minutes is then judged late by its `catch-up` window and skipped with that
  reason, and nothing in Run history says why a run was late. Skipping is what a moment behind a
  working run already gets, and it leaves a record.
- Measure the gap in milliseconds or in clock minutes. The check runs every 30 seconds, so a
  moment is found some seconds after its time. Counted in milliseconds, an automation written for
  exactly every five minutes would lose a run each time one check was a second quicker than the
  one before. A `cron` line names minutes, so the gap is counted in minutes.
- Run now: let it through, or hold it to the floor. Letting it through suits a person trying an
  automation out. But `schedules.run` is also open to the `holi` command, which an agent can be
  allowed to call, so main cannot take a Run now as a person's wish. One rule without an exemption
  was chosen.
- Whether a run a person started counts for the moments after it. It does: the question is when
  the automation last started, not who asked.
- Events: skip them like a moment, or keep holding them. A batch of events is not a time on a
  clock, and dropping it would lose the files or mail it names. It stays held and starts at the
  first check after the floor.

## Decision

A run of an automation does not start within the floor of that automation's previous start,
whatever caused either of them: a `cron` or `at` moment, a run made up for a missed moment, an
event, or Run now. The previous start is the latest started record in the automation's history
(`latestStarted`), so a start that failed to launch does not count, and neither does a run whose
session failed.

The rule is one function, `startsTooSoon(previousStart, now)`, beside the constant in
`packages/shared/src/schedule.ts`. It compares the two times as whole clock minutes: 09:00:29 and
09:05:01 are five minutes apart. The gap counts either way round, so after a clock set back a
previous start five minutes or more ahead of the clock holds nothing.

It is enforced in one place, `fire` in `automations/main/scheduler.ts`, which every start goes
through. `fire` checks it after the check for a previous run that is working or waiting on the
person, and before it stops an idle previous session, so a refused start stops nothing.

The trigger router asks the same function, to keep a batch of events held, not to enforce the
floor: a batch handed to `fire` too soon would be dropped.

The parser's check of one `cron` line stays as it was, as early feedback.

A refused start is recorded the way a moment behind a working run is: a skipped record in Run
history, dated at the moment (for Run now, at the time it was asked), with the trigger and a line
saying the previous run started less than five minutes ago. Repeats of it merge into one record,
as ADR 0050 describes. Run now returns that record, and `holi schedules run` prints it as skipped
with the same line. Nothing is added to `schedules.json`.

## Consequences

Runs an automation loses to the floor:

- Every time of a `cron` list that falls less than five minutes after another one that ran.
- A clock moment less than five minutes after an event run or a Run now. A daily 09:00 automation
  that a file event started at 08:57 does not run at 09:00.
- An `at` time less than five minutes after an event run or a Run now. It is the automation's
  only clock moment, so it never runs.
- The moment after a run made up for a missed one, when the two starts are less than five minutes
  apart: woken at 09:07 with `*/10`, the 09:00 moment runs at 09:07 and the 09:10 moment is
  skipped.
- For an automation written for exactly every five minutes, the moment after any run that started
  a clock minute or more late.
- A Run now less than five minutes after the previous start, which includes trying an automation
  twice in a row. The person waits, or reads the record.

A gap can be up to 59 seconds short of five minutes, because whole minutes are compared.

A previous run that failed does not hold the next one, so an automation whose session fails each
time can still start once a minute from a list of times a minute apart.

A list of `cron` lines closer than the floor is still accepted when the file is saved. The person
learns of it from the skipped records.

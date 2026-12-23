# 0075: A cron line has one set of moments over a clock change

- Status: Proposed
- Date: 2026-12-23

## Context

`nextCronTime` in `packages/shared/src/cron.ts` answers when a `cron` line comes next. The
scheduler's check, the newest missed moment, the next time shown in a list and in the editor,
and the inferred moment of an older run record all ask it. It stepped a local `Date` forward
field by field until every field matched, which went wrong in two ways.

On the nights the clock changes ([#1469](https://github.com/syv-ai/holi/issues/1469)):

- Asked inside the hour that a change back repeats, it could answer with a time before the
  question, so an automation for every five minutes was due at every check of that hour.
- Asked before that hour, it passed over the second time round. A line for every half hour had
  nothing for an hour and a half.
- A fixed time in the hour that a change forward skips had no moment that day.

For a date that never comes, like `0 0 31 2 *`
([#1478](https://github.com/syv-ai/holi/issues/1478)), it took 200,000 steps to answer that
there is none, at every check and every list, and the line was accepted without a word.

## Options considered

- What established schedulers do. They do not agree. The
  [cron of most Linux systems](https://man7.org/linux/man-pages/man8/cron.8.html) treats jobs
  at a specific time, or further apart than an hour, specially: those in a skipped hour run
  immediately, and none runs twice in a repeated one. Jobs that run more often are scheduled
  normally. The Go library [robfig/cron](https://pkg.go.dev/github.com/robfig/cron/v3) does not
  run jobs that fall in the skipped hour.
  [Quartz](https://www.quartz-scheduler.org/documentation/quartz-2.3.0/tutorials/crontrigger.html)
  warns that a change can cause a skip or a repeat. The first is the only one of the three where
  a daily job runs once on every day of the year, so Holi follows it.
- How to tell an interval from a fixed time. Linux cron looks for a `*` at the start of the
  minute or hour field. Holi already reads a line by what its fields accept when it describes
  one ("Every 30 minutes, 01:00–03:59"), so the same reading decides here: `0,30 1-3 * * *` and
  `*/30 1-3 * * *` are the same line, are described the same and run the same.
- When a skipped time runs: at the jump, or as long after it as the time was into the skipped
  hour. At the jump, several times in the skipped hour become one run, and no moment moves past
  a later one.
- Where a date that never comes is refused: when any file is read, or when one is saved.
  Refusing at every read stops an automation that runs today on its other lines, or on an event,
  until someone edits the file. Accepting it everywhere hides a mistake from the person who can
  correct it.

## Decision

A line has one ordered set of moments in the computer's time zone, and `nextCronTime` answers
with the first one strictly later than the time it is asked from, or none.

- A time the clock shows once is a moment.
- A time the clock shows twice is a moment the first time. It is one the second time too when the
  line runs through the hour: it accepts every hour of the day, or its minutes are an even step
  through the whole hour.
- The times the clock skips are together one moment, the one at which the clock jumps. A line
  that accepts every hour has none for them, because its next time is less than an hour away.

Nothing in the rule names an hour or a length of change, so it holds for a change of thirty
minutes and for one at midnight. A skipped time belongs to the date it was written for.

The search finds the next date and time by calendar arithmetic, passing whole months and whole
days, and only then asks the time zone when that is. It looks at most 97 months ahead, the
longest wait there is between two leap days counted from the month of the first.

A line never comes when it names only days that none of its months has and leaves the weekday
open (`neverComes`). `schedules.save` refuses a draft with any such line, naming it. A file that
is read is refused only when every `cron` line is one and it has no `on`. Otherwise it keeps
running on what it has left, and the line adds nothing.

`latestDueRun` halves the time away without the step
[ADR 0062](0062-what-comes-once-waits-for-its-start.md) gave it for an answer that lies before
its question, since there is none now.

## Consequences

Every caller of `nextCronTime` gets the same moments, so the time a list shows is the time the
check looks for.

A line with a few uneven minutes in some hours, like `15,45 1-3 * * *`, is a set of fixed times.
It has no run in the second pass of a repeated hour, and one extra at the jump, which can be
closer to its next time than the line's own spacing. The five-minute floor of
[ADR 0057](0057-one-rule-holds-an-automations-starts-apart.md) still holds there.

A line every two hours is a set of fixed times too, so on the night a clock goes back two of its
runs can be three hours apart.

A line for one minute of every hour, in a zone that changes by thirty minutes, has two moments
half an hour or an hour and a half apart on each of those nights.

An `at` time is not part of this. One in the skipped hour is still read as an hour later on the
clock, and one in the repeated hour as the first.

A file whose only lines never come was listed as on, with no next time, and could be started with
Run now. It is now listed as invalid with the reason. A file that has such a line beside a good
one says nothing about it until it is saved from the editor, which refuses it.

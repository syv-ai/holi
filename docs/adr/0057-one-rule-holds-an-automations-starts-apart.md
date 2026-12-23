# 0057: One rule holds an automation's starts apart

- Status: Proposed
- Date: 2026-12-22

## Context

An automation is meant to run no more often than every five minutes
(`MIN_SCHEDULE_GAP_MINUTES`). Nothing enforced that as one rule. Two places each held a part of
it:

- The parser (`parseScheduleFile`) refuses a `cron` line whose own times of day are closer than
  the floor. It looks at one line at a time.
- The trigger router (`due`) held a batch of events until the floor had passed since the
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

A run's record holds when the run started, what started it (a clock moment, an event or Run now)
and how it went. It does not hold the clock moment a run was started for.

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
- Skip the moment or run it later. Running it later loses no run. It was not chosen, for three
  reasons. A held moment is a new state: the check consumes a moment when it looks at it, so
  holding one needs somewhere to keep it, in `schedules.json` or in memory that a restart loses.
  An automation written for every five minutes whose runs are pushed back never gets its times
  back: each held run holds the next. And an automation with a `catch-up` window shorter than the
  wait would have its held moment judged late and skipped with that reason. An automation without
  a window, which is the default, would simply run late. Skipping is what a moment behind a
  working run already gets, and it leaves a record.
- From where the gap is measured. From the previous start to now is the plain reading, and it
  costs an automation written for exactly every five minutes a run whenever the run before it
  started late: in a simulated day with checks up to two minutes late, 62 of 288 moments were
  skipped, and behind five other automations that each take eight seconds to launch, 35 of 72.
  The parser already keeps the times of one `cron` line a floor apart, so two clock runs that
  each started on time are measured from moment to moment.
- How a clock run's moment is known: read back from the automation's times as they are now, or
  kept on the run's record. Read back, an edit to the times changes what an old run was: a run
  made up late for a missed moment becomes an on-time run once a time is written just before its
  start, and the reverse. So the record of a clock run keeps the moment it was started for
  (`moment`). A run that started less than two clock minutes after that moment
  (`ON_TIME_START_MINUTES`) started on time. One that started later was made up for a missed
  moment and counts from its start.
- What a record written before `moment` existed means. It cannot be told whether that run
  started on time, so it is measured from its start, like a run made up late. That can cost an
  automation written for every five minutes one moment after the update.
- Milliseconds or clock minutes. The check runs every 30 seconds, so a moment is found some
  seconds after its time. A `cron` line names minutes, so gaps are counted in whole minutes.
- Run now: let it through, or hold it to the floor. Every capability is told which door it was
  called through. The `ui` door is the renderer's, and a plugin's main side calls through it too
  (`ctx.call`). The only caller of `schedules.run` at that door today is the Run now button, so
  there it is the person's own act, the way cancelling a scheduled send is, and trying an
  automation twice in a row is what the button is for. A plugin that came to call it from its
  main side would be let through as well, and would have to be looked at then. Through the `holi`
  command it can be an agent that was allowed to call it, so that door is held, and so is a call
  that names no door.
- Whether a run a person started counts for the starts after it. It does: the question is when
  the automation last started, not who asked.
- Events: skip them like a moment, or keep holding them. A batch of events is not a time on a
  clock, and dropping it would lose the files or mail it names. It stays held.
- Put a batch back when the start it was taken for is refused after all. Not built. A batch put
  back must not bring back events that an approval change discarded, must merge with events heard
  since, and must tell a refusal from a cancelled start. The batch is read later instead: by
  `fire`, after its own question has passed and nothing is left that can refuse the start.

## Decision

A start is refused when it comes less than five clock minutes after the automation's previous
start, measured as described below. That holds for a `cron` or `at` moment, a run made up for a
missed moment, an event, and Run now through any door but `ui`, which today means the `holi`
command. Run now in the app is not held by the floor. It is still refused while the previous run
is working or waiting on the person. A run it starts counts as the previous start for whatever
comes next.

This is not five minutes between any two starts. What it leaves open is listed under
Consequences.

The previous start is the latest started record in the automation's history (`latestStarted`),
so a start that failed to launch does not count, and neither does a run whose session failed.
An event start is also held by the last launch made for its batch, whatever came of it
([ADR 0062](0062-what-comes-once-waits-for-its-start.md)).

The gap is measured in one of two ways (`startsTooSoon` in `packages/shared/src/schedule.ts`,
beside the two constants):

- Both runs are clock runs that started on time: from the previous run's moment to this one's.
- Anything else, which is an event, a Run now or a run made up for a missed moment on either
  side: from the previous start to now.

A clock run started on time when it started less than two clock minutes after the moment it was
started for, which its record keeps as `moment` (`runStart`). A record without one, which is
every record written before this decision and every run an event or Run now started, has no
moment and is measured from its start. Both gaps are counted in whole clock minutes, either way
round, so after a clock set back a previous start five minutes or more ahead of the clock holds
nothing.

There are two timing rules and they are independent. This one classifies a start for spacing:
"on time" is less than 120 seconds after the moment, it only chooses how a gap is measured, and
it never makes a moment eligible to run. Whether a moment found late may still run is the other
rule, proposed in [#1459](https://github.com/syv-ai/holi/pull/1459): an allowance of 60 seconds
for eligibility and for an awake machine's continuity. The two do not share a constant and
neither reads the other's.

One function in `automations/main/scheduler.ts`, `refusalOf`, answers whether an automation may
start now, and why not: the previous run is working, it is waiting on the person, or the floor.
`fire`, which every start goes through, asks it twice. The first time is before it stops an
idle previous session, so a refused start stops nothing. Stopping that session and confirming
the approval take time, and the answer can change meanwhile: a kept-open session goes back to
work, or the clock moves. So `fire` asks again once both are done, with the time and the
automation's state and sessions read again, and that answer is the one that counts. Nothing is
awaited between it and the launch. The time of that last question is the start: it is the `at`
of the run's record, the automation's `lastRun`, the time in the session's name and prompt, and
what the next start is measured from. The router no longer holds any part of the rule.

A batch of events is asked about in that one place too. The check only asks the trigger router
whether a batch is due and hands the start to `fire`. `fire` reads the batch from the router
only after its last question has passed, right before it launches. The batch is removed once
the run has started ([ADR 0062](0062-what-comes-once-waits-for-its-start.md)). An event start
that `fire` refuses changes nothing: no record, no `lastRun`, and the batch stays held with
whatever was heard since. It is asked about again at every check.

The parser's check of one `cron` line stays as it was, as early feedback.

A refused clock moment is recorded the way a moment behind a working run is: a skipped record in
Run history, dated at the moment, with a line saying the previous run started less than five
minutes ago. Repeats of it merge into one record, as ADR 0050 describes. A refused
`holi schedules run` is recorded the same way, dated when it was asked, and the command prints
`skipped:` and that line. The one thing added to `schedules.json` is the `moment` of a clock
run's record.

`lastRun` is where the next check looks for moments from. A clock moment that left a record
moves it, whether the moment ran, failed to launch or was refused, so a refused moment is skipped
and not run later. A refused `at` time is the exception: it leaves no record and waits
([ADR 0062](0062-what-comes-once-waits-for-its-start.md)). A launch that threw is a failed launch
like any other. A Run now or an event start moves it only when a run started. One that was refused
or failed to launch leaves it alone: moving it made a clock moment just before it disappear
without a record.

A start that stops before it launches for another reason writes nothing, whatever asked for it:
the automation was turned off or changed meanwhile, the idle previous session could not be
stopped, or the approval could not be confirmed. A clock moment that ends this way does not move
`lastRun` and is asked about again at the next check.

## Consequences

Runs an automation loses to the floor:

- A time of a `cron` list that falls less than five minutes after another one that ran, when the
  check finds it less than two clock minutes after its time. Found later than that it is a run
  made up for a missed moment and is measured from the previous start to now: with 09:00 and
  09:04 in a list and the 09:00 run started on time, the 09:04 moment is skipped when a check
  finds it up to 09:05:59 and runs when the first check to find it comes at 09:06:00.
- A clock moment less than five minutes after an event run or a Run now. A daily 09:00 automation
  that a file event started at 08:57 does not run at 09:00.
- An `at` time less than five minutes after an event run or a Run now is not lost to the floor:
  it waits, and runs once the floor has passed unless its `catch-up` window is shorter than the
  wait ([ADR 0062](0062-what-comes-once-waits-for-its-start.md)).
- The moment after a run made up for a missed one, when the two starts are less than five minutes
  apart: woken at 09:07 with `*/10`, the 09:00 moment runs at 09:07 and the 09:10 moment is
  skipped.
- For an automation written for exactly every five minutes, the moment after a run that started
  two clock minutes or more after its time. Sleep does that, and so does a check that is that
  slow or that many launches ahead of it in one check.
- A `holi schedules run` less than five minutes after the previous start.
- A `holi schedules run` after the clock was set back to a time less than five minutes before
  the previous start: the gap is counted either way round, so it is skipped until the clock is
  five clock minutes from that start again. A batch of events waits the same way.

Starts that are closer than five minutes all the same:

- Two clock runs that each started on time can start as little as three minutes apart: one at
  09:01:59 for 09:00 and the next at 09:05:00.
- A gap measured from a start can be up to 59 seconds short of five minutes, because whole
  minutes are compared: an event run started at 09:00:59 and a clock run at 09:05:00.
- Run now in the app starts at once, however recent the previous start.
- A run whose session failed is not a previous start for any start, and neither is a start that
  failed to launch, except that a batch waits five minutes after a launch made for it
  ([ADR 0062](0062-what-comes-once-waits-for-its-start.md)). So an automation whose session
  fails each time can still start once a minute from a list of times a minute apart, and
  `holi schedules run` can start it again right away.

A batch of events starts at the first check after the floor that finds the automation free. A
clock moment that comes due first takes the start, and the batch waits another floor. Beside a
`cron` for every five minutes, whichever starts first keeps the starts. After a clock run, each
later moment comes due before the batch may start, so the events never get a start, as before
this decision. After an event run, each clock moment falls inside the floor and is skipped, for
as long as a new batch is waiting each time the floor has passed.

A refusal does not lose a batch, and neither does a previous session that could not be stopped
or an approval that could not be confirmed: the batch is read after all three. A launch that
failed leaves a failed record that names the events, and the batch stays for the next try
([ADR 0062](0062-what-comes-once-waits-for-its-start.md)). So does a start whose approval could
not be read again after the launch, and a started run whose record could not be written, when
the session could be stopped. A start cancelled while it launched, by turning the automation off
or changing its approval, discards the events as that change does anyway.

Nothing bounds how long a batch is held or how large it grows while the automation stays on and
its start keeps being refused. The run that finally starts names the first few events and counts
the rest.

A batch also outlasts a check at which the Google connections could not be read. The
automation cannot be told to be on or off at such a check, so it starts nothing, and what it
holds is kept until a check that can tell. A check that finds the automation off, changed,
deleted or its account disconnected discards the batch, as before.

An idle previous session that refuses to stop is asked to stop again at every check, for a clock
moment and for a batch alike, and Run history shows nothing of it.

In the app, Run now shows nothing when it is refused for a previous run in the way: the button
goes busy and comes back, and the reason is the skipped record in Run history.

A list of `cron` lines closer than the floor is still accepted when the file is saved. The person
learns of it from the skipped records.

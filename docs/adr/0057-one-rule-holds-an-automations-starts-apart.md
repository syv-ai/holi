# 0057: One rule holds an automation's starts apart

- Status: Superseded in part by [ADR 0098](0098-machine-approvals-and-event-delivery.md)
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
and how it went. Older records do not hold the clock moment a run was started for.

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
- How a clock run's moment is known. Reconstructing it from the current automation's times can
  assign a late run a different occurrence, especially with several cron lines or an edited
  schedule. New successful clock runs instead record their actual due occurrence in the
  additive `scheduledAt` field, including late runs. Only older records missing that field
  use reconstruction from the current schedule as a compatibility fallback.
- Treat every older record without a stored moment as a late run. This avoids inferring
  whether it was on time, but can cost an automation written for every five minutes one
  moment after the update. The compatibility fallback is retained only for records missing
  `scheduledAt`; a new record never reinterprets its occurrence after an edit.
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

Both clock starts must be at or after their own recorded moments and strictly less than
120 seconds late (`ON_TIME_START_MINUTES`) to use moment-to-moment spacing. New successful
clock runs store the actual due occurrence as `scheduledAt`, never a reconstructed nearby
occurrence. This survives reloads and schedule edits. A legacy record missing the field uses
`onTimeMoment` to infer its moment; a present but invalid field does not use that fallback
and is treated as having no known moment. Both gaps are counted in whole clock minutes,
either way round, so after a clock set back a previous start five minutes or more ahead of
the clock holds nothing.

This spacing classification is independent of missed-run eligibility. For `none`,
[ADR 0054](0054-a-moment-found-within-a-grace-is-on-time.md) permits only occurrences within
the uninterrupted awake attachment and at most 60 seconds late, inclusive. Positive windows
and unlimited catch-up retain their own eligibility rules; qualifying clock starts can still
use the separate, strictly-less-than-120-seconds spacing rule.

One function in `automations/main/scheduler.ts`, `refusalOf`, answers whether an automation may
start now, and why not: the previous run is working, it is waiting on the person, or the floor.
`fire`, which every start goes through, asks it before it stops an idle previous session, so a
refused start stops nothing. Stopping that session and confirming approval take time, and
an idle session can go back to work or the clock can move meanwhile. After those awaited
prerequisites, `fire` reads the current automation, provider, Holi and account readiness,
approved state and sessions again. It asks the refusal rule with one fresh admission time;
nothing is awaited between that final question and launch. That time is the run record's
`at`, the automation's `lastRun`, the time in the session name and prompt, and the basis
for the next start. The router no longer holds any part of the rule.

A batch of events is asked about in that one place too. The check only asks the trigger router
whether a batch is due and hands the start to `fire`. `fire` asks `refusalOf` with a fresh read of
the automation's state, and reads the batch from the router only after that answer, the stop
of an idle previous session and the approval check have all passed,
right before it launches. After awaited prerequisites, final admission samples fresh time and
live sessions, checks ownership and awake continuity, rechecks missed-run eligibility for
clock starts, and asks the refusal rule again. A successful record's `at` and `lastRun` use
that same admission time. Suspension after dispatch does not cancel launch ownership. The
batch is removed once the run has started
([ADR 0062](0062-what-comes-once-waits-for-its-start.md)). An event start that `fire` refuses
changes nothing: no record, no `lastRun`, and the batch
stays held with whatever was heard since. It is asked about again at every check.

The parser's check of one `cron` line stays as it was, as early feedback.

A refused clock moment is recorded the way a moment behind a working run is: a skipped record in
Run history, dated at the moment, with a line saying the previous run started less than five
minutes ago. Repeats of it merge into one record, as ADR 0050 describes. A refused
`holi schedules run` is recorded the same way, dated when it was asked, and the command prints
`skipped:` and that line. Successful clock runs add only `scheduledAt` to their records in
`schedules.json`; existing records remain readable.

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
or an approval that could not be confirmed: the batch is read after all three. During a
temporary Google account lookup failure, a previously held batch is retained only while the
current schedule, provider and Holi identity still match the approved fingerprint. Such an
unconfirmed automation receives no new events or interest, does not sweep or move a consumed
watermark, and cannot launch. Its batch becomes routable only when the same account approval
is verified again. Confirmed missing accounts, disabled or invalid schedules, changed provider
or Holi approval, and detach discard held causes. Changing another automation's approval
resets only that automation and does not prune an unrelated unconfirmed batch. For an
unchanged, verified approval, a launch that failed leaves a failed record that names the
events, and the batch stays for the next try
([ADR 0062](0062-what-comes-once-waits-for-its-start.md)). So does a start whose approval could
not be read again after the launch, and a started run whose record could not be written, when
the session could be stopped. A start cancelled while it launched, by turning the automation off
or changing its approval, discards the events as that change does anyway.

Nothing bounds how long a batch is held or how large it grows while the automation stays on and
its start keeps being refused. The run that finally starts names the first few events and counts
the rest.

An idle previous session that refuses to stop is asked to stop again at every check, for a clock
moment and for a batch alike, and Run history shows nothing of it.

In the app, Run now shows nothing when it is refused for a previous run in the way: the button
goes busy and comes back, and the reason is the skipped record in Run history.

A list of `cron` lines closer than the floor is still accepted when the file is saved. The person
learns of it from the skipped records.

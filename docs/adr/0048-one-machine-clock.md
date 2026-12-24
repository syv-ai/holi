# 0048: One clock for work done at a time on this machine

- Status: Proposed
- Date: 2026-12-22

## Context

Three plugins do work at a time on this machine, and each had its own timer loop:
automations (`automations/main/scheduler.ts`, every 30 seconds, first check 5 seconds
after the vault attaches), scheduled Gmail send (`google/main/index.ts`, every 20 seconds,
first check at activation, [ADR 0046](0046-machine-local-scheduled-send.md)) and task
reminders (`tasks/main/reminders/runtime.ts`, every 60 seconds, first check at start).
All three are the same kind of loop: a periodic check that compares what is due with the
time it reads then, never a timer per due item, so a laptop that slept does not wake to
a stale timer. That shape was written three times and could drift apart.

What each loop does on a check differs on purpose. Automations collapse missed moments
into one run. Scheduled send holds a time it missed by more than its grace and never
sends late. Reminders fire whatever has come due and has not been delivered, however
late, behind a record of what was delivered.

## Options considered

- Leave the three loops as they are: nothing moves, and the shape stays written three
  times.
- One clock in `packages/shared`: that package holds browser-safe domain rules, and this
  is main-process runtime that only plugins' main sides use.
- One clock on the plugin context (`ctx`): the reminder loop starts from the app-wide
  background context and the other two from a vault activation, so it would be added to
  both, and a clock needs nothing a context holds.
- One clock as a plain function in core main, offered through `plugin-api.ts`, the way
  `jsonFileStore` is.
- How much the clock owns. Joining a check that is still running was a candidate, but
  the loops disagree: automations join it, scheduled send joins it and checks once more
  afterwards (in its coordinator, which also orders checks after recovery), and
  reminders do neither. A time source was a candidate too, but each loop reads time in
  its own form (a `Date`, a local date and time as text, milliseconds) and also outside
  its checks. Noticing system resume was not considered for the clock: of the three,
  only scheduled send does it, as part of its recovery.
- One interval for all three: each loop has its own constant (30, 20 and 60 seconds), and
  nothing in the code or the docs says they are meant to be equal.

## Decision

`startMachineClock` in `src/main/machine-clock.ts`, exported from `plugin-api.ts`, is the
one clock. It has no Electron dependency. It owns what all three loops share:

- A check every `everyMs`, on one `setInterval`.
- A first check: at start, or `firstAfterMs` later when that is given.
- `stop()`, which starts no further check, the delayed first one included, and resolves
  when every check the clock started has settled. A check counts from the moment the
  clock calls it. `stop()` has no timeout, so it is as slow as the slowest check, and a
  check must never await it: it would wait on itself. A check may call it without
  awaiting.

It takes the check as a function and knows nothing about what is due. It starts a check
on every interval whether or not the last one has finished, so checks may overlap:
joining or skipping is each loop's own rule. Each loop also keeps its own interval, its
own time source and its own missed-time policy. A check handles its own failures; the
clock does not catch them. All three loops catch a failed check, write it to the log and
check again at the next interval.

Automations, scheduled send and task reminders run on it. Their intervals and first
checks are what they were.

## Consequences

The periodic shape is written once, and its rules (the interval, the first check at
start or after a delay, and what `stop()` does) are tested in
`apps/desktop/test/machine-clock.test.ts`. What stays with a loop is tested at the loop:
that it starts the clock with its own interval and first check, and stops it when its
vault or the app goes away. A new loop of this kind starts from `startMachineClock`. The
clock is small: joining and time sources stay per loop, so a rule about those still has
to be made in each. If a second loop comes to share one of those rules, it can move into
the clock then.

Task reminders have since come to join a running check, as automations do. Each still does so in
its own loop: an automations check is also asked for outside the clock, so its join has to sit
where every caller passes.

Other loops on a `setInterval` are not on it, among them Google's calendar reminders,
mail attention, mail label tasks, mail label classifier and triggers, the agent's memory
sweep, the updater and the vault's pull and heal timers. They were not part of this
decision and can move when someone touches them.

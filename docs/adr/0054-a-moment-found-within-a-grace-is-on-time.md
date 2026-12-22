# 0054: A moment found within a grace of its time is on time

- Status: Proposed
- Date: 2026-12-22

## Context

An automation's `catch-up` says how late a missed moment may still start: `none`, or a time such
as `30m`. The scheduler checks every 30 seconds, so every moment is found a little after it came
due. The check compared that lateness with the window, and with `catch-up: none` the window is
zero: any lateness was over it and the automation never ran
([#1433](https://github.com/syv-ai/holi/issues/1433)). `0m` and `'0'` are the same window. The
smallest other window the grammar has, `1m`, already ran a moment found half a minute late.

Scheduled Gmail send answers the same question for its own checks:
[ADR 0046](0046-machine-local-scheduled-send.md) lets an ordinary check send up to a grace after
the time (`SEND_GRACE_MS`) and holds anything later as missed.

## Options considered

- Have the scheduler remember, in memory, since when it has been checking without a break, and
  hold only moments older than that to their window. This was built and dropped. A moment that
  came due while Holi was checking was no longer held to any window, so a `10m` automation whose
  Holi could not be read for two hours started two hours late, and so did one whose previous
  session could not be stopped, or whose time was edited to one already past. It also had blind
  spots that each needed explaining: a sleep shorter than its gap, a sleep in the middle of a
  check, and a clock set forward.
- Ask the operating system about sleep and wake. It answers for sleep only, not for a closed
  vault or a check that could not start the run.
- Floor the window at a grace. No state, and every window keeps its meaning: later than the
  window is skipped, whatever the reason the run could not start sooner.
- How long the grace is: one check interval is exceeded by an ordinary late timer, so it is two.
- Whether the grace is one constant shared with scheduled send. The two plugins do not import
  each other, they check at different intervals, and sending mail late costs more than starting a
  prompt late, so send allows one of its intervals and automations two of theirs.

## Decision

A moment found at most `ON_TIME_GRACE_MS` after its time is on time and runs, whatever its
`catch-up`. The grace is two check intervals, one minute. `catch-up` governs anything later, as
it did: the window used is the larger of the window and the grace, and a moment later than that
is recorded as skipped. A moment found exactly one grace late still runs.

The scheduler does not ask why a moment is late. A vault opened 20 seconds after a `none` moment
runs it, and so does a laptop that wakes under a minute after one. By the letter of "missed"
those were missed. Running them under a minute late is the accepted cost of a rule with no state.

When several moments came due, the latest of them is the one judged, as before.

This is the choice ADR 0046 made for scheduled send. The two graces are the same notion, each
plugin's own constant sized to its own check interval. They are not one shared value.

## Consequences

`catch-up: none` runs a moment found up to a minute late and never one found later. Windows of
`1m` and up behave as they did.

A `none` moment that comes due inside a check lasting more than a minute is skipped. So is one
found late because the clock was set forward, because the Holi or a Google connection could not
be read for a while, or because every check failed for some minutes. A `10m` moment the checks
saw but could not start within ten minutes is skipped, as before.

A person sees a skip in the automation's Run history: the record written for a moment missed by
more than its catch-up window, dated at the moment. That record and when it is written are
unchanged, except that a zero window now writes it only after the grace.

The comparison is between instants, so a daylight saving change does not make a moment look late
or on time. Which local times a cron line names on those days is the cron rule's business and is
unchanged.

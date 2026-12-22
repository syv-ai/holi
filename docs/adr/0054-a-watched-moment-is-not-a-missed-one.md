# 0054: A moment Holi was checking through is not a missed one

- Status: Proposed
- Date: 2026-12-22

## Context

An automation's `catch-up` says how late a missed moment may still start: `none`, or a time such
as `30m`. A missed moment is one Holi was not there for: the laptop slept, or Holi or the vault
was closed.

The scheduler checks every 30 seconds, so every moment is found a little after it came due. The
check compared that lateness with the window for every moment, missed or not. With `catch-up:
none` the window is zero, any lateness is over it, and the automation never ran
([#1433](https://github.com/syv-ai/holi/issues/1433)). A short window had the same problem
whenever a check came later than it.

Nothing told the scheduler whether it had been there when a moment came due.

## Options considered

- Give every window a grace of one check interval. A moment found by the next check passes, but
  so does a moment that passed just before Holi opened, and a moment that came due while one slow
  check held the next one up does not.
- Ask the operating system about sleep and wake. It answers for sleep only, not for a closed
  vault or a check that did not run, and it puts Electron into a scheduler that runs under plain
  Node in its tests.
- Have the scheduler remember since when it has been checking without a break, and apply the
  window only to moments older than that.
- Where that memory lives: in the process, or in `userData/schedules.json`. Nothing was checking
  while Holi was closed, so a stored value is a break by definition when it is read back.
- How long a silence counts as a break: one check interval is exceeded by ordinary timer drift,
  so it has to be more than one.

## Decision

The scheduler remembers, in memory and for the open vault, the time since which it has been
checking without a break. That time starts when the vault is attached. The start of each check
and the end of each check mark that the scheduler was there. A check that begins more than
`WATCH_GAP_MS` (two check intervals, one minute) after the last mark is a break, and the time
restarts at that check.

A due moment at or after that time was watched: it runs whatever its `catch-up` says. A moment
before it was missed, and `catch-up` applies as it did: the moment runs when it is no older than
the window and is recorded as skipped otherwise. With `none` a missed moment is always skipped.
When several moments came due the latest of them is the one judged, as before.

The comparison is between instants, so a daylight saving change does not look like a break or
hide one. Which local times a cron line names on those days is the cron rule's business and is
unchanged.

The record of a moment skipped for its window is unchanged, and so is when one is written for a
moment that was missed.

## Consequences

`catch-up: none` now means what it says: run on time, never afterwards.

A moment that comes due between the vault opening and its first check runs. So does one that
comes due while a slow check is still going, because the end of that check is a mark.

A sleep or a stall shorter than a minute is not a break, so a moment inside it runs even with
`none`. A laptop that sleeps in the middle of a check and wakes to finish it leaves no break
either: the end of the check marks the time after waking. A clock set forward by more than a
minute reads as a break.

The memory is gone when the vault is detached or Holi quits, so every moment before the vault was
attached is a missed one, however recently Holi was last open.

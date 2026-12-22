# 0054: An awake check may run a moment slightly after its time

- Status: Accepted
- Date: 2026-12-22

## Context

An automation chooses its own missed-run policy: `none`, a window such as `30m`, or
unlimited catch-up when the setting is omitted. The scheduler checks every 30 seconds.
Comparing every delay with a zero window made `none` skip ordinary scheduled work
([#1433](https://github.com/syv-ai/holi/issues/1433)).

A polling delay is not permission to catch up after opening a vault or waking the
computer. With `none`, a moment missed in either case must be skipped, even when it
is discovered only 20 seconds late. `0m` and `'0'` express the same policy.

## Options considered

- Keep a strict zero window. Ordinary timer delay prevents otherwise timely runs.
- Floor every window at one minute. Simple, but also runs moments missed before
  startup or during sleep, contrary to the selected policy.
- Infer continuous activity from the gaps between checks. A short sleep, or sleep
  during an awaited check, can be indistinguishable from normal processing delay.
- Track attachment and operating-system power events, while retaining a bounded
  polling tolerance. This distinguishes missed work without granting an unlimited
  allowance to a slow check or an unavailable dependency.

## Decision

For `none`, an occurrence is eligible only within the current uninterrupted awake
attachment and at most one minute after its scheduled instant, inclusive. Attachment
starts the interval immediately, so work due before the first delayed check can run.
Suspension ends that interval; resume starts a new one. Earlier occurrences are
recorded as skipped rather than replayed.

Positive catch-up windows retain their inclusive bounds across startup and resume.
An omitted window remains unlimited. When several occurrences are due, the scheduler
considers the latest one and coalesces missed work as before.

The automations plugin lazily loads Electron power monitoring during activation and
injects suspend/resume notifications into its plain-Node scheduler. Its attached
lifetime owns the subscription. Continuity and activation guards retire stale
callbacks and checks across suspension, replacement and disposal. A suspended check
does not consume occurrences. Eligibility and fresh time are checked again after
awaited prerequisites, immediately before admitting a scheduled launch.

The shared machine clock remains a timer, not the owner of missed-run policy
([ADR 0048](0048-one-machine-clock.md)). Gmail scheduled-send policy is unchanged
([ADR 0046](0046-machine-local-scheduled-send.md)); the plugins do not share a grace
constant or recovery policy.

## Consequences

A `none` automation can run slightly late during ordinary awake polling, but opening
the vault or waking within the same minute does not authorize a missed occurrence.
A processing delay longer than the allowance still skips it. Positive windows must
also remain valid when prerequisites finish; unlimited catch-up has no lateness cap.

Already admitted launches and existing sessions are not cancelled solely because
the machine suspends. Their existing ownership and late-launch cleanup rules remain
in force. Manual runs and event-trigger policy do not gain a catch-up setting.

The power distinction depends on Electron receiving operating-system notifications.
Fixture tests verify handling and adapter cleanup, not physical sleep delivery.
Comparisons use instants; cron interpretation across daylight-saving changes is
unchanged.

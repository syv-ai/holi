# 0099: Check the run before acting on its session

- Status: Accepted
- Date: 2026-12-27

## Context

The session list keeps the last successful answer for display. After a failed
refresh, absence from that list could start a second automation or lose the last
lines of a meeting. An old busy row could hold a schedule after the run ended.

## Options considered

Clearing the list on failure would look like every session ended. A flag that a
listing once worked, or a single snapshot for a whole tick, cannot account for
later launches. A recorded finish is not proof either: someone can resume a kept
session.

## Decision

Keep the display list. Ask the agent about an individual run through the UI-only
`agent.runStatus` capability. Holi answers from its own jobs, terminals and Pi
runs directly. For Claude Code it refreshes the supervisor listing for the
observation. Failure, including a malformed listing, is unknown rather than a
cached result. The missing-executable exception from ADR 0086 still applies.

The scheduler checks the previous run again before dispatch. One minute permits
a missed Stop check, not an assumption that the session ended. The sync safety
cap releases sync without announcing a turn end. A real Stop can still arrive.
This replaces the list-based judgment described in
[ADR 0050](0050-an-automations-previous-run-stays-in-its-history.md) and the
scheduler’s absence-only check in
[ADR 0086](0086-removing-an-automation-or-a-holi-stops-its-runs.md).

## Consequences

A failed read can skip a start, but cannot by itself close the earlier run.
A persistent outage can hold starts until a reliable reading is available.
Checks cost additional listings. Mail and merge jobs retry within their work
budgets. A meeting retries during its existing final-pass window; it does not
advance the transcript cursor on an unavailable answer.

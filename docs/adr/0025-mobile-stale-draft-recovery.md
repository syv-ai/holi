# 0025: Retained mobile stale-draft recovery

- Status: Accepted
- Date: 2026-12-13

## Context

A revision refusal preserves a mobile draft, but the native editor also needs an
explicit route back to the current saved note without losing the retained body.

## Options considered

- Replace the stale draft immediately: loses unacknowledged text.
- Require copying to the clipboard before reloading: clipboard replacement is not
  durable recovery.
- Retain previous bodies in the machine-local draft record before switching the
  editor to the current saved source.

## Decision

Extend the version-3 record from [0024](0024-durable-mobile-note-drafts.md) with an
optional list of recovered LF bodies. An explicit reload reads the current saved
source and records both that source and the retained draft before changing the
editor. It writes no vault file. Each retained body remains available to copy,
including after restart and subsequent edits. A failed settings confirmation leaves
the original editor state intact. New edits use the freshly read revision and the
same revision-checked publication path.

## Consequences

External edits are never silently replayed or overwritten. Recovery uses the same
confirmed, size-limited machine-local settings, not the clipboard or Git. Repeated
explicit recoveries retain additional bodies and therefore consume more settings
space; a failed write refuses the transition rather than dropping older recovery.
Older applications reject the extended record rather than overwriting it.

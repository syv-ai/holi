# 0024: Durable mobile note drafts

- Status: Accepted
- Date: 2026-12-13

## Context

The mobile note browser is replaced with pages and vault selections, while note
buffers must survive both those lifetimes and process restarts. Draft recovery
must not overwrite a note changed elsewhere, and Markdown frontmatter and line
endings must remain lossless.

## Options considered

- Keep buffers in the browser: simple, but page disposal loses typing.
- Store draft files in the vault: exposes transient edits to Git and sync.
- Store versioned projections in machine-local settings and publish through
  revision-checked vault storage: survives restart without changing vault files
  until explicit flush.

## Decision

Use machine-local settings keyed by canonical remote, branch and normalized path.
Persist the original Markdown projection basis, expected source and revision, projected
saved body, newest LF body, and an optional in-flight publication candidate. Retain clean
projection context across saves so typed body text that resembles frontmatter and the
initial newline convention survive cold recovery. Before publication, confirm both the
candidate and current body in settings; edits while publication awaits must retain that
candidate and persist their newest body. On retry or cold recovery, accept only the
expected source or exact candidate bytes, never arbitrary external bytes. A failed
publication retains its candidate until that uncertainty is reconciled. The application
owns draft coordinators keyed by remote and branch; browsers may expose handles but do not
own their lifetime. A settings write failure keeps the newest body in memory, restores
the last acknowledged record when possible, and remains retryable; failed rollback
poisons only that key for the process. The browser may continue to present the saved file
when draft opening fails.

## Consequences

Drafts remain local and do not enter Git or network sync. Settings persistence is
limited in size. Confirmed flush supports recovery after ordinary process restart,
not power-loss durability. A clean retained projection context is not dirty intent and
does not block external edits; dirty records remain recoverable when a note cannot
currently be read. Changed or unreadable notes must be resolved rather than rebased or
silently overwritten. This decision covers draft ownership and storage,
not native editing UI or cancellation of save work on page changes.

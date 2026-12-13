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

Use machine-local settings keyed by remote, branch and normalized path.
Persist the original Markdown projection basis separately from the latest expected
source and revision, along with the edited LF body. Retain the basis across saves so
typed body text that resembles frontmatter and the initial newline convention survive
cold recovery. Flush through vault storage and retain recovery state when publication
refuses. The application owns draft coordinators keyed by
remote and branch; browsers may expose handles but do not own their lifetime.
Settings mutations are accepted only after flush confirmation. On failure, restore
the prior cache value and confirm that rollback; if confirmation fails, refuse all
further access to that key for the process. The browser may continue to present the
saved file when draft opening fails.

## Consequences

Drafts remain local and do not enter Git or network sync. Settings persistence is
limited in size. Confirmed flush supports recovery after ordinary process restart,
not power-loss durability. Changed or unreadable notes must be resolved rather than
rebased or silently overwritten. This decision covers draft ownership and storage,
not native editing UI or cancellation of save work on page changes.

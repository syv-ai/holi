# 0109: Reconcile alongside unrelated turns

- Status: Accepted
- Date: 2026-12-28

## Context

A session waiting for an answer could prevent anyone from settling an unrelated
conflict. [ADR 0088](0088-sync-runs-in-rounds-while-a-session-waits.md) already
separates incoming work from a turn's own changes during an automatic pull.

## Options considered

- Waiting for all turns protects shared files but can stop sync for hours.
- Ignoring all turns risks opening or abandoning a merge under an active writer.
- Check the conflicting paths and reuse the turn boundaries of a sync round.

## Decision

Only the agent's sole sync hold admits an explicit merge operation. The plugin
checks working-tree snapshots and earlier turn segments against the conflict paths.
Ask waits on the particular turn, not the session lifetime, then checks again.
Abandon also checks the session associated with the merge. The loss checks from
[ADR 0087](0087-a-merge-is-opened-and-abandoned-without-losing-edits.md) still apply.

The computed merge tree and the local commit bound the incoming range. Opening and
abandoning use opposite directions. A turn ending before a merge is committed uses
a working-tree snapshot rather than treating the old HEAD as the result.

## Consequences

Git sees a shared working tree, not the process that wrote a file. Changes between
turn boundaries are attributed to the most recently started active turn. Earlier
edits stay with their turn. Simultaneous writes by older turns or a person can be
misattributed. This is coordination, not a file lock. A new turn or a write can
still race a check; Git's overwrite checks remain necessary.

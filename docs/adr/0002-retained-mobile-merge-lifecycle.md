# 0002: Retained mobile merge lifecycle

- Status: Accepted
- Date: 2026-12-06

## Context

[0001](0001-retained-mobile-merge-preparation.md) prepared faithful conflicts but
refused their publication. A usable unresolved checkout must retain that evidence
without holding Git locks or making ordinary storage wait for crash recovery.
Abort must not overwrite edits made after publication or confuse a different
merge with the caller's selection.

## Options considered

- Treat conflicts as unfinished completed integrations: cold recovery would
  replay working images over legitimate edits and keep storage blocked.
- Introduce another rollback publisher and coordinator: duplicates the inode,
  authorization and crash-recovery rules at their most consequential seam.
- Extend the existing coordinator and file publisher with settled semantic state
  and a separately witnessed inverse direction.

## Decision

Use the existing native integration, file and journal modules. Version 2 publishes
only the conflicted index and planned working images; HEAD and reflogs stay at
ours. Original index bytes, object inventories, serialized stages, working
preimages and inode witnesses remain journal-owned until abort. Each original
commit tree is independently authorized before content access. Stage evidence is
checked against the saved index. Settling durably releases every owned Git lock.
Settled transactions are not recovery-pending and cold recovery skips their
working files. Native ordinary commit and tree preparation check the retained
hold independently of the current index's conflict bits.

The public interface exposes nullable merge identity and commit metadata, and an
exact merge-id abort. Abort validates the managed binding before either mutation
or a no-active no-op; a different active merge is refused. It uses no credentials,
network, shell Git, hooks, filters or helpers. The canonical-root serialization and
native mutation lease remain the mutation owners.

Abort preflights the whole inverse before its destructive phase. Conflict images
and changed files must still have their expected bytes, modes and inodes; the
publisher checks structural replacements before hashing leaves. Index inversion
restores exact original bytes when the retained index is unchanged. Otherwise,
path/stage/blob/mode deltas identify merge-owned entries; overlapping newer index
changes refuse and unrelated entries survive. Index edits are prepared only in an
owned snapshot, then published through durable exclusive rename witnesses.

Inverse working images run through the same file publisher, using separate
progress and immutable preimage artifacts. Preparation remains settled and
retryable until it has all evidence, so a safe preflight refusal cannot block
storage. Each preparation attempt owns its index artifacts and scratch inodes.
The durable aborting phase precedes destructive publication; aborted is
cleanup-only. Recovery retires only owned private artifacts, displaced metadata,
locks and empty owned directories, preserving unrelated working content.

## Consequences

The retained state is useful without a parallel merge engine, long-held Git locks
or conflict-marker generation. Settled storage edits remain possible, but edits
overlapping abort's inverse must be moved aside or otherwise reconciled before
abort can succeed. Journal budgets also bound inverse evidence and can safely
refuse an oversized abort before live mutation.

Version-1 fast-forward recovery and clean divergent publication keep their
existing format. Acknowledgment and completion extend this retained lifecycle
through [0004](0004-acknowledged-mobile-merge-completion.md); they reuse its
ownership and inverse-publication safeguards.

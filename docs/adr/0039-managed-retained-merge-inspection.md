# 0039: Managed retained merge inspection

- Status: Accepted
- Date: 2026-12-18

## Context

Retained merges preserve conflict-stage evidence after their live index stages are
cleared. Callers need checked access to that evidence and a complete current-result
inventory without weakening the native transaction's identity, authorization, recovery
or consent rules.

## Options considered

- Expose native dictionaries directly, leaving each caller to validate identity, paths,
  binary payloads and acknowledgment consistency.
- Fold inspection into working-copy status, changing its established shape and mixing
  ordinary status with retained evidence.
- Add three managed operations over the existing native authority and canonical-root
  serialization, returning checked domain data.

## Decision

The managed working-copy interface exposes `inspectMerge()`,
`readMergeSide(mergeId, path, side)` and `captureMergeResult(mergeId)`. Inspection is
scoped to the current managed identity and exact retained merge and validates its UUID,
commit OIDs, conflict stages, clean entries, and acknowledgment evidence. Side reads use
the native selector for a recorded path and base/ours/theirs side, return binary bytes,
and distinguish an absent stage from a present empty blob. Result capture returns the
complete current path/blob/mode inventory for later review. It does not acknowledge,
write, publish, or persist the inventory.

The existing `WorkingCopyStatus` shape remains unchanged. Operations stay serialized
under the canonical-root lock and use native canonical-root locks, recovery, managed
identity, remote/branch binding and path authorization as the authorities. Existing
acknowledgment and commit holds remain independent; inspection does not grant consent.

## Consequences

Callers can inspect merge evidence after live index stages have been cleared without
reconstructing it from working files. Results are validated before crossing the managed
interface, and native side reads remain restricted to recorded conflict entries. A
captured inventory is only a candidate for a separate, explicit review and acknowledgment
flow; it is not proof of consent or permission to complete the merge.

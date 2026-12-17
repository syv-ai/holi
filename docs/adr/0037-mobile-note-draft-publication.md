# 0037: Mobile note-draft publication

- Status: Accepted
- Date: 2026-12-17

## Context

The note-draft coordinator can durably checkpoint local draft work, while managed
working-copy publication owns credentials, transport and bounded non-fast-forward
recovery. Callers must not be able to interleave a save or relocation between those
steps or duplicate managed Git policy.

## Options considered

- Ask callers to checkpoint and publish separately: leaves a gap for queued edits,
  relocation and cold retained drafts.
- Add publication behavior to the draft coordinator: preserves operation ordering
  while reusing managed publication as the single network and conflict authority.
- Add a second native publisher: duplicates authentication, recovery and conflict
  safeguards.

## Decision

Expose an explicit `publish(metadata)` operation on the coordinator. It captures and
validates metadata before queueing, strictly checkpoints the selected remote and branch
using the existing checkpoint operation, then delegates to managed working-copy
publication without releasing the coordinator queue. It returns the checkpoint receipt
and whether newer draft work remains pending. Managed publication continues to own
credentials, transport, one bounded non-fast-forward recovery and retained-conflict
refusal. Publication failure does not roll back the durable local checkpoint.

## Consequences

Callers receive one ordered operation and do not implement Git policy. Publication
success means checkpointed history was published, not that newer draft work or both
sync directions are complete. Credential-free offline operations remain unchanged.

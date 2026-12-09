# 0007: Retained mobile acquisition selections

- Status: Accepted
- Date: 2026-12-09

## Context

A failed or cancelled mobile acquisition can leave a validated receipt and partial stage
beside the intended checkout target. A later selection for another branch of the same
remote must not become permanently blocked, and recovery must not destroy the earlier
receipt or stage evidence. Foreign remote ownership and existing checkout identity checks
remain safety requirements.

## Options considered

- Refuse every receipt for a different branch, which preserves evidence but prevents a
  valid selection from retrying indefinitely.
- Delete or rewrite unmatched receipts and stages, which allows retry but destroys
  evidence and risks removing data the current acquisition does not own.
- Retain all validated same-remote receipts and consider only an exact remote-and-branch
  match for resume and publication.

## Decision

Under the existing canonical-root hold, reject receipts for a foreign remote. Keep
same-remote receipts and their stage contents unchanged, and resume only a receipt whose
remote and branch exactly match the selected identity. Otherwise begin a distinct stage;
native exclusive publication arbitrates the target. Existing targets continue to require
matching remote, branch and native identity.

## Consequences

A still-unpublished selection can be retried without changing prior evidence or bypassing
managed checkout identity checks. Multiple retained stages can consume disk until handled
through a separately designed lifecycle; this decision adds no cleanup coordinator.

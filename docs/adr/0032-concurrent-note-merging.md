# 0032: Conflict-preserving concurrent note merging

- Status: Accepted
- Date: 2026-12-15

## Context

Concurrent note edits can overwrite incoming content under the local-body-wins policy of [0018](0018-lossless-editor-sync.md). Persistence must not depend on an agent finishing or being available.

## Options considered

- Keep local-body-wins: simple, but incoming text can disappear.
- Block saving for resolution or approval: delays persistence and sync.
- Persist deterministic merges with marked overlaps, then accept optional bounded agent answers: retains both alternatives in the same note without blocking sync.

## Decision

Merge note bodies against their last accepted baseline. Save disjoint edits together and overlaps with standard markers in the original note. Keep markers editable and visibly unresolved; preserve structured Markdown as opaque source where necessary. Expected-text writes, bounded reconciliation retries and reload revisions prevent stale reads or queued cleanup snapshots from losing newer edits.

After markers are persisted, ask the selected agent for conflict-range answers without approval. Only tools-disabled adapters qualify: Claude Code and Pi currently do; Codex does not. Validate bounded output and exact conflict identities, preserve surrounding text, and reject stale answers. Unavailable, failing or unsupported agents leave markers saved and synced.

## Consequences

Neither an agent nor a separate conflict copy owns persistence. People can edit unresolved alternatives directly. Literal markers can remain in synced notes until resolved. Agent failures do not block saving; persistent filesystem contention still fails a required flush visibly. The flush-before-commit and managed-Git reconciliation requirements of 0018 remain unchanged.

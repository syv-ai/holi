# 0004: Acknowledged mobile merge completion

- Status: Accepted
- Date: 2026-12-08

## Context

The [retained lifecycle](0002-retained-mobile-merge-lifecycle.md) exposes conflicts
and safe abort without advancing HEAD. Clearing conflict stages or removing
markers does not establish consent to the resolved result. Completion must bind
that consent to exact files and survive process death without losing either
parent or overwriting newer working content.

## Options considered

- Infer consent from a clean index: external edits could authorize unreviewed
  bytes, paths or modes.
- Start an ordinary commit transaction beside the retained journal: competing
  recovery owners could disagree about locks, the index and retained evidence.
- Explicitly acknowledge the complete result and extend the existing commit
  publisher within the retained transaction.

## Decision

Acknowledge a complete path/blob/mode inventory against current working files.
Publish its stage-zero index without rewriting those files or advancing HEAD.
Persist consent, tree and index evidence in the retained journal. Acknowledgment
is settled semantic state, remains subject to ordinary commit holds and preserves
safe abort. Its identity and captured result must be revalidated for completion.

The existing native commit publisher supports the retained journal through an
internal interface. It creates a commit with ordered parents [recorded ours,
recorded theirs], including when the result tree equals ours. Integration remains
the recovery authority; no second transaction namespace or publisher is created.

Abort derives inverse working paths from the original tracked inventory and
integration's captured working-path provenance, not from every path in
acknowledgment. Acknowledgment must inventory the complete result, so it can
include a pre-existing untracked draft that integration never published.
Treating every acknowledged path as merge-owned would delete that draft during
abort. The retained plan records existing untracked path names without reading
file contents; paths created by merge resolution remain inverse-owned and are
removed as before. Older plans without provenance preserve ambiguous added paths
rather than risk deleting user content.

Before ref publication, recovery unwinds only completion-owned preparation and
keeps the acknowledged resolution available for retry or abort. After publication,
it completes the exact recorded commit, index and reflogs without recapturing
working files. Durable cleanup retires only owned evidence and locks.

## Consequences

Callers must explicitly acknowledge the full intended result and obtain fresh
consent after it changes. Completion is offline and retains the existing managed
identity, authorization, serialization and mutation-lease rules. Ordinary commits
keep their one-parent interface. Retained completion adds publisher progress to
the existing journal, so its recovery and abort interoperability require native
process-interruption coverage as well as portable bridge tests.

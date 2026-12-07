# 0001: Retained mobile merge preparation

- Status: Superseded by [0002](0002-retained-mobile-merge-lifecycle.md)
- Date: 2026-12-06

## Context

Mobile integration publishes completed fast-forwards and clean divergent merges
through one journal, snapshot and witnessed file publisher. Conflicts need a
different target: HEAD stays at ours while the index retains unresolved stages.
Directory/file conflicts also mean that the union of otherwise valid commit
trees cannot be authorized as a single tree.

## Options considered

- Keep refusing conflicts during libgit2 merging: prevents preparing the data a
  durable pending merge needs.
- Pass conflicts into completed-publication recovery: would confuse an
  unresolved layout with a completed commit and cannot provide safe abort.
- Prepare a separate discriminated plan through the existing native preparation
  interface, but refuse publication until the lifecycle is coordinated.

## Decision

Use the third option. A retained plan has version 2, kind and outcome
`retained-conflict`, target equal to the original HEAD, the base and incoming
commit identities, clean stage-zero entries, explicit nullable base/ours/theirs
path/blob/mode entries and a real serialized staged index. Each stage is checked
against its own originating commit tree. The serialized index is reopened and
checked against the merge index, including every stage. Tree inventories and
the required path set are validated independently, never as a prefix-free union.

The unresolved working layout keeps ours, including ours being absent, while
unrelated clean merge results remain available. Clean entries blocked by an
unresolved directory/file shape stay in the clean inventory and staged index,
not at invented working paths or conflict-marker files. Binary bytes are not
converted to text. No merge commit is created for a retained plan.

Preparation uses owned snapshot staging and the existing object installation
and file image preparation. It writes no live index, refs, merge metadata or
working files. It introduces no coordinator or publisher. The production
coordinator explicitly refuses retained plans, and the version-1 durable
publication validator rejects retained-plan fields.

## Consequences

Native callers can inspect and validate complete conflict preparation without
exposing an unfinished merge to users. Existing clean integration and recovery
formats stay unchanged. Authorization still precedes content reads and checks
the base, ours and theirs inventories independently.

This is not durable conflict retention or abort yet. A follow-up must coordinate
the pending journal format, installation/recovery, adapter authorization, a
persistent pending-merge hold, and witnessed rollback that preserves later edits.
Completion and acknowledgment are outside this checkpoint.

# 0032: Mobile note-draft checkpoints

- Status: Accepted
- Date: 2026-12-16

## Context

Offline working-copy commits must include required mobile note drafts without committing
an older version after publication failure. Drafts can survive in machine-local settings
without an open editor, while typing must remain available during native commit.

## Options considered

- Let callers flush open handles and invoke Git separately: misses cold retained records
  and scatters publication ordering and failure handling.
- Add a second journal or commit orchestration layer: duplicates the existing draft
  recovery and native working-copy publication protocols.
- Put explicit checkpoint ownership on the app-owned draft coordinator and delegate
  publication to the existing working-copy commit function.

## Decision

The coordinator exposes `checkpoint(metadata)`. It validates and captures metadata before
queueing, invokes an optional credential-free native Git recovery preflight that validates
the canonical root and working-copy identity, then recovers and strictly publishes dirty
records scoped by canonical remote and branch before delegating to `commitWorkingCopy`.
It enumerates the established settings keys rather than introducing another draft index. Clean projection records preserve
interpretation but are not published or replayed. Opens, autosaves, relocation and
checkpoints share the existing queue; synchronous typing and confirmed retention continue
while native commit runs. The result carries the working-copy commit receipt and whether
newer draft work remains pending. The production native shell injects the offline native
working-copy adapter; no automatic trigger or network operation is added.

## Consequences

Required publication and unresolved relocation/settings recovery refuse before Git
publication. Existing storage revision checks, native canonical-root locking, merge holds,
identity checks and path exclusions remain authoritative. Newer typing is retained for a
later checkpoint rather than included in an already-started commit. A local checkpoint
is not synchronization.

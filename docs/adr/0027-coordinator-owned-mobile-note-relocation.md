# 0027: Coordinator-owned mobile note relocation

- Status: Accepted
- Date: 2026-12-14

## Context

A mobile note's path is its identity. Moving through storage alone leaves retained
editor handles and cold draft records able to restore old links or target the old
path. Storage can reject after retaining a roll-forward journal, and settings or
metadata can fail after durable filesystem success. Neither a rejected promise nor
an existing destination is sufficient evidence of the final identity.

## Options considered

- Let browser pages flush and rename: spreads ordering and recovery obligations
  across callers and cannot account for unopened retained drafts.
- Flush every draft and reconstruct editors from the destination: unrelated failures
  impede relocation, original projection interpretation is lost, and older handles
  remain unsafe.
- Put relocation and its machine-local evidence in the application-owned draft
  coordinator, retaining storage's existing filesystem journal.

## Decision

The coordinator exposes `move(from, to)` and `retryMoveRecovery(path)`. Both return
`NoteMoveResult`: the durable path and draft, with independent optional metadata and
recovery warnings. Before proven success, failures throw without reassigning the
original identity. After acknowledged storage success, bookkeeping failure cannot
turn the result back into a failed filesystem move.

Serialize opens, saves and relocation through one coordinator operation queue.
Strictly flush the source and relevant backlink drafts, including records retained
without an open handle, rather than using best-effort `flushAll`. Pass the source's
acknowledged revision to storage. Refuse a retained destination record and require
an existing public destination folder; neither creation nor relocation invents parents.
Typing while relocation awaits remains retained and is rewritten into the adopted
projection before subsequent publication.

Confirm versioned, remote-and-branch-scoped machine-local relocation evidence before
calling storage. It includes original draft records and exact postimages computed by
the shared full-document link rewriter, matching storage's schema-4 journal. Reads may
finish storage's existing roll-forward after a rejected move. Recovery proves source
absence and every affected postimage before adopting the new identity; it never
resubmits storage's move. Exact unchanged preimages with no destination permit
retiring an unsubmitted or unapplied intent without claiming success.

Rekey retained source handles and update backlink handles without rebuilding their
Markdown interpretation from newly typed fences. Rewrite the original projection
basis and projected bodies together, preserving BOM, frontmatter, newline conventions
and archived recovered bodies. Older handles forward by handle identity, not by an
old path that might later be reused.

After confirming transformed draft records, persist a settled evidence phase. Further
editing can then proceed while metadata retry only calls the existing idempotent
`NoteMetadata.move`. Production browsing and relocation share the same lazy metadata
instance. Keep evidence until bookkeeping and metadata finish; report their failures
separately from local filesystem success.

## Consequences

Callers receive one relocation interface instead of owning save ordering, rekeying or
crash recovery. Storage remains responsible for filesystem safety, and shared rewriting
remains the single link grammar. Evidence and retained projections consume additional
size-limited machine-local settings space; inability to confirm evidence refuses the
move before storage runs. Unproven or conflicting recovery blocks publication rather
than overwriting newer files. Local relocation does not imply a Git commit, push or sync.

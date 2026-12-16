# 0018: Pending editor buffers and flush-before-commit

- Status: Superseded by [0032](0032-concurrent-note-merging.md); its flush-before-commit requirements are retained
- Date: 2026-12-10

## Context

This record captures the existing implementation on the date above.

Disk is the source of truth while an editor may hold a newer buffer. Pulls, agents
and CLI writes can change the same file. Replacing an editable dirty note's body
on every disk event would discard typing; committing before a required flush would
leave that typing outside the commit. User-owned hooks and filters can also rewrite
staged content.

## Options considered

- Replace the body on every disk event: straightforward, but discards pending edits.
- Automatically three-way merge every dirty editor buffer: potentially combines
  changes, but requires editor conflict handling that is not implemented.
- Preserve pending note-body edits, reload clean bodies with minimal editor
  transactions, and await required flushes before settling disk state.

## Decision

For an editable note with pending body edits, `document-view.tsx` keeps that body
rather than applying the incoming body. Frontmatter can follow disk when it has no
local metadata edits. A clean body reload goes through `apply-reload.ts`, which
replaces the smallest changed ProseMirror range, maps the selection and avoids
adding the external update to undo history. This is not a dirty-buffer three-way
merge or an overlapping-edit conflict-resolution interface.

Operations requiring settled disk state await their buffers' saves and fail closed
when a required save fails. Managed Git pulls merge a clean tree and abort conflicts
unless explicitly handed to the agent for reconcile. Sensitive CLI delivery checks
hook/filter effects rather than assuming a successful write preserved its bytes.

## Consequences

Ordinary reloads preserve typing and editing state, but local body edits win over
an incoming body; the next save can replace those incoming changes. This policy
does not guarantee lossless combination of concurrent body edits. A required flush
failure can block settlement instead of silently committing an older disk version.

`packages/shared/src/merge3.ts` serves shipped-file updates and fenced agent
delivery, not interactive dirty-note reloads. See
`apps/desktop/src/plugins/agent/main/host/capabilities.ts`,
`apps/desktop/src/main/vault/active-vault.ts`,
`apps/desktop/src/main/router.ts`, [editor](../features/editor.md), and
[vaults and sync](../features/vaults-sync.md).

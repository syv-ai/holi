# 0107: Record a pull before moving files

- Status: Accepted
- Date: 2026-12-28

## Context

[ADR 0082](0082-a-merge-is-computed-before-files-change.md) puts missing files back when
Git reports a failed move. If Holi dies first, autosave can commit the disappearance as
a deletion. When a teammate renamed a note, the next pull can then drop a committed but
unpushed edit from the shared note.

## Options considered

- Restore every missing file on startup. This also undoes unrelated deletions.
- Undo the whole checkout. This can overwrite newer edits.
- Record the possible deletions before the move and reuse the missing-file recovery.

## Decision

This supersedes only the recovery timing and storage in ADR 0082. Before asking Git to
fast-forward, Holi atomically installs a recovery record in the worktree's Git metadata.
It contains the destination commit and the changed paths except those already missing.
If the record cannot be saved, the move does not start.

On restart, reaching the destination means the move finished. Otherwise, only recorded
paths now missing from the working tree relative to HEAD need recovery. They block
managed commits until the pull puts them back or they are no longer missing. Existing
files are not overwritten. Older lists of unresolved paths still work.

## Consequences

A process interruption no longer needs a failure handler to run. This does not promise
recovery from storage failure or a separate commit that already removed the note.
Deleting an affected file during the interrupted checkout can still bring it back.

# 0082: A merge is computed before any file changes

- Status: Proposed
- Date: 2026-12-24

## Context

A pull may meet uncommitted edits: files held back from autosave, or a note saved just after the
check that the tree is clean. When this clone and the remote both have commits and the incoming side
changes one of those files, `git merge` refuses. Before it refuses it has saved the edits as a
stash, and afterwards it resets the whole tree and applies the stash again. A file written in
between stops the stash from being applied. Every other uncommitted edit is then gone, and
`git stash list` is empty.

A fast-forward does not work like that. Git compares the files it would change with the edits first,
and refuses with nothing touched.

## Options considered

- Check for overlapping edits before `git merge`. It leaves the time between the check and the
  merge open, and an edit made then is lost the same way.
- Only fast-forward while the tree has edits. Pulls then stop for as long as both sides have
  commits.
- Merge in a second work tree. It works with any git version, and writes a full copy of the vault
  for every merge.
- Compute the merge in git's object store with `git merge-tree --write-tree`, make the commit with
  `git commit-tree`, and fast-forward to it.

For the conflicts a reconcile leaves in the tree, `git merge` has the same fault, so it needs an
answer too:

- Run `git merge` once the computed result shows conflicts. It can still refuse and reset.
- Bring the computed files in with `git merge --ff-only --squash`, which checks as a fast-forward
  does and leaves `HEAD` where it is, then record the conflict stages and `MERGE_HEAD`.

For a git without `merge-tree --write-tree` (before 2.38):

- Fall back to `git merge`. The edits can still be lost, on the machines nobody tests on.
- Refuse the merge and say that git must be updated.

## Decision

`mergeRemote` (`apps/desktop/src/main/git.ts`) computes the merge first, for a pull and a reconcile
alike, and only then moves the tree with a fast-forward. When `HEAD` or the remote branch moved
while it computed, it does nothing and the next pull tries again.

Conflicts with one answer are settled in the computed tree. The memory index is built from the
memories in that tree, so an uncommitted memory on disk neither ends up in it nor stops the merge. A
pull that conflicts leaves the tree as it was. A reconcile brings the computed files in and records
the merge, so it can be finished or aborted with plain git. Autosave waits until it has done so.

With a git older than 2.38 a pull still fast-forwards. When both sides have commits, sync pauses and
says that git must be updated.

The fast-forward rule in [ADR 0078](0078-an-unreadable-gitignore-stops-managed-commits.md) is no
longer needed, because every merge now leaves uncommitted edits alone.

## Consequences

An edit saved to a file at the moment git writes that same file can still be overwritten. That is
git's own window, and it is the same for every fast-forward.

Merge drivers and `.gitattributes` apply as before. Holi's merge commit runs no `pre-merge-commit`,
`prepare-commit-msg` or `commit-msg` hook, since `git commit-tree` runs none; `post-merge` still
runs. The commit is signed when `commit.gpgSign` is set.

A reconcile writes `MERGE_HEAD`, `MERGE_MODE` and `MERGE_MSG` itself.

A pull no longer waits for a clean tree. It used to, and a change Holi never commits, such as an
edit to a local file that git tracks, stopped every pull. Now git refuses only when an incoming
change meets that very file, and sync pauses and names it.

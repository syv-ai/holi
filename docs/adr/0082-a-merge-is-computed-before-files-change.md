# 0082: A pull computes its merge before any file changes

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

- Check for overlapping edits before `git merge`. An edit made between the check and the merge is
  lost the same way.
- Only fast-forward while the tree has edits. Pulls then stop for as long as both sides have
  commits.
- Merge in a second work tree. It works with any git version, and writes a full copy of the vault
  for every merge.
- Compute the merge in git's object store with `git merge-tree --write-tree`, make the commit with
  `git commit-tree`, and fast-forward to it.

For a move that git cannot finish, because a file is locked or the disk is full:

- Record the move and undo it. Holi then has to tell a file git wrote from one a person or an agent
  wrote since, while other git commands run. It was tried, and the undo itself lost work: it replaced
  files somebody was writing, and undid a merge an agent had open.
- Leave it. Autosave then commits what git had already deleted. When the teammate had moved a note
  that has an unpushed edit here, the next pull takes that for a deletion made here, and the edit is
  gone for everyone.
- Leave what arrived, and put back only the files git deleted. That writes no path that exists, so it
  cannot replace what somebody wrote, and it needs no record on disk.

For a git without `merge-tree --write-tree` (before 2.38):

- Fall back to `git merge`. The edits can still be lost, on the machines nobody tests on.
- Refuse the merge and say that git must be updated.

## Decision

A pull (`mergeThenMove` in `apps/desktop/src/main/git.ts`) computes the merge first, and moves the
tree with `git merge --ff-only` once it is known to be clean. A pull that conflicts leaves the tree as
it was. When `HEAD`, the branch or the remote branch changed while it computed, it does nothing, and
the next pull tries again.

Conflicts with one answer are settled in the computed tree. The memory index is built from the
memories in that tree, so an uncommitted memory on disk neither ends up in it nor stops the merge.

Before the tree moves, Holi refuses when that would lose a file no commit holds
([ADR 0078](0078-an-unreadable-gitignore-stops-managed-commits.md)). What arrives is read from the
finished merge.

With a git older than 2.38 a pull still fast-forwards. When both sides have commits, sync pauses and
says that git must be updated. It also pauses when the remote shares no history with this clone.

When git cannot finish a move, Holi puts back the files it deleted (`putBackTaken`): those the move
changes, that were there before it and are missing now. They are written elsewhere first and then
copied, and only to a path where nothing is. This happens inside the pull, and autosave does not run
during a pull. What did arrive stays. If a file cannot be put back, because the disk is still full or
something else is in its place, nothing is committed, sync pauses and names it, and every later pull
tries again first.

Reconcile is not part of this. It still runs `git merge` in the tree, and abandoning it runs
`git merge --abort`.

## Consequences

A pull no longer waits for a clean tree. It used to, and a change Holi never commits, such as an edit
to a local file that git tracks, stopped every pull. Now a pull is refused only when it meets a change
here, and sync pauses with the reason.

An edit saved to a file at the moment git writes that same file can still be overwritten. That is git's
own window, and it is the same for every fast-forward.

A file that cannot be replaced or made, because it is locked, its folder is read-only or the disk is
full, stops the move halfway. The files git could write have the teammate's text, and autosave commits
them under this person's name. The next pull merges the rest. Files moved, added or deleted by the
teammate end up as they meant, since the old ones were put back.

A file git had written only in part, or left empty on a full disk, is committed like that. It cannot be
told from a file somebody emptied or cut short, so Holi does not replace it. The next pull may conflict
on it or keep it short. The history has the whole text.

A file somebody deletes while the move is failing comes back, as in
[ADR 0078](0078-an-unreadable-gitignore-stops-managed-commits.md). Holi only remembers what it could
not put back while it runs: after a restart, or when Holi itself is killed during the move, autosave
commits those deletions.

A conflict is reported only when a reconcile could start. While a file that Holi does not commit is
in its way, sync pauses and names both.

Uncommitted edits can still be lost in a reconcile, in the way described above.

Merge drivers and `.gitattributes` apply as before, and a driver may print. The merge commit runs no
`pre-merge-commit`, `prepare-commit-msg` or `commit-msg` hook, since `git commit-tree` runs none;
`post-merge` still runs. The commit is signed when `commit.gpgSign` is set. The settings `merge.ff`,
`merge.log` and `rerere.autoupdate` no longer count in a pull.

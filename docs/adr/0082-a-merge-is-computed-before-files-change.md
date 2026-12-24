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
and refuses with nothing touched. Two things get past that check. A file that cannot be replaced,
because it is locked or the disk is full, stops git after it has written others. And a file deleted
here without a commit counts as unchanged, so git brings it back.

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
answer too. Whatever writes them must not leave conflict markers on disk that git does not know belong
to a merge, because autosave would commit them.

- Run `git merge` once the computed result shows conflicts. It can still refuse and reset.
- Bring the computed files in with `git merge --ff-only --squash`, then record the conflict stages and
  `MERGE_HEAD`. A stop in between leaves markers without a merge, and git runs the `post-merge` hook
  there.
- Record the conflict stages and `MERGE_HEAD` first, then move the files with `git read-tree -m -u`,
  which checks as a fast-forward does and runs no merge hook.

For a move that stops halfway:

- Leave it. Autosave then commits half of a teammate's change as the person's own.
- `git reset --hard`. It takes every uncommitted edit with it.
- Write down what the move is before it starts, and undo exactly that.

For a git without `merge-tree --write-tree` (before 2.38):

- Fall back to `git merge`. The edits can still be lost, on the machines nobody tests on.
- Refuse the merge and say that git must be updated.

## Decision

`mergeRemote` (`apps/desktop/src/main/git.ts`) computes the merge first, for a pull and a reconcile
alike, and only then moves the tree. When `HEAD`, the branch or the remote branch changed while it
computed, it does nothing and the next pull tries again.

Conflicts with one answer are settled in the computed tree. The memory index is built from the
memories in that tree, so an uncommitted memory on disk neither ends up in it nor stops the merge. A
pull that conflicts leaves the tree as it was.

Before the tree moves, Holi refuses, and names the files, when the move would bring back a file deleted
here without a commit, or replace a local or secret file that git ignores here. Other ignored files,
such as `.DS_Store`, are replaced; while `.gitignore` is unusable none are. A local file that git tracks
and that was deleted here does come back: Holi never commits that deletion, so refusing would stop
every later pull. Then git checks the rest in a dry run.

The move is written to `.git/holi-move` before the first change and removed after the last one. While
that file is there and no move is running, sync is paused and `commitAll` refuses. A clean merge moves with
`git merge --ff-only`. A reconcile moves in this order:

1. The index gets the merged files and the conflict stages, so `git commit` refuses.
2. `MERGE_HEAD` is written, so git knows of the merge.
3. `git read-tree -m -u` writes the files, against a copy of the old index.

If any step fails, the move is undone at once (`settleMove`). If Holi stopped, the next open or the next
pull does it. Every file that holds one of the two versions, is missing, or was written only in part
gets the version in `HEAD`. A file with anything else in it was edited since and is left alone. If that
is a file that conflicted, it may hold markers, so nothing is undone: sync stays paused, names the file,
and goes on once the person moves it away or abandons the merge.

A reconcile does not start while files are staged, as `git merge` does not: finishing it would commit
them, local files included, and `git merge --abort` would delete them. The reason names them. When a hook refuses
Holi's own commit, `commitAll` unstages what it had staged, so that does not get in the way.

Abandoning a reconcile undoes the same move (`abortMerge`), from a record kept in `.git/holi-merge`, and
gives the conflicted files back their old text. `git merge --abort` would also delete whatever was
staged meanwhile. A merge Holi did not open is still abandoned with `git merge --abort`.

With a git older than 2.38 a pull still fast-forwards. When both sides have commits, sync pauses and
says that git must be updated. It also pauses when the remote shares no history with this clone.

The fast-forward rule in [ADR 0078](0078-an-unreadable-gitignore-stops-managed-commits.md) is no
longer needed, because a merge now leaves uncommitted edits alone.

## Consequences

A pull no longer waits for a clean tree. It used to, and a change Holi never commits, such as an edit
to a local file that git tracks, stopped every pull. Now a pull is refused only when it meets a change
here, and sync pauses with the reason.

An edit saved to a file at the moment git writes that same file can still be overwritten, and so can a
deletion or an ignored file made between the check and the move. The first is git's own window, and it
is the same for every fast-forward.

While a reconcile moves its files, which takes milliseconds, the index is not locked. A `git add -A` and
commit from an agent in that moment would commit half of the merge.

Undoing cannot tell a file written in part from one whose end the person deleted after the stop. It
restores both. No text is lost, but that deletion is.

If the process that is stopped is git itself, git may leave its `index.lock` behind. Holi does not remove it.

Closing a vault waits for a running move for up to 10 seconds, and starts no new one.

Merge drivers and `.gitattributes` apply as before, and a driver may print. Holi's merge commit runs no
`pre-merge-commit`, `prepare-commit-msg` or `commit-msg` hook, since `git commit-tree` runs none;
`post-merge` runs after a clean merge, and not for a reconcile. The commit is signed when
`commit.gpgSign` is set.

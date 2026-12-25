# 0087: A merge is opened and abandoned without losing edits

- Status: Proposed
- Date: 2026-12-25

## Context

A conflict stops pulls and pushes until somebody settles it. Main could open the merge in the vault
folder (reconcile) and take it out again (abandon), but nothing in the app called either. A button
makes both ordinary, so both have to be safe for edits that no commit holds.

They were not:

- Reconcile ran `git merge` in the vault. When an uncommitted edit is in its way, git saves the edits
  as a stash, resets the whole tree and applies the stash again. A file written in between stops the
  stash from being applied, and the other edits are gone
  ([ADR 0082](0082-a-merge-is-computed-before-files-change.md) describes it for pulls).
- Abandon ran `git merge --abort`. It throws away every staged change, also one to a file the merge
  never touched. An agent that runs `git add -A` stages everything. And it refuses altogether when a
  file the merge brought was edited afterwards, which leaves no way out.

## Options considered

For opening the merge:

- Refuse when anything is uncommitted, then run `git merge`. An edit written after the check is lost
  the same way. A held-back large file would also stop every reconcile.
- Record the move and undo it. It was tried for pulls and lost work (ADR 0082).
- Compute the merge as a pull does, and move the tree with `git read-tree -m -u`, which compares the
  files it would change with the disk first and refuses with nothing touched.

For abandoning it:

- Keep `git merge --abort`, and unstage first. It still refuses over an edited file.
- Compute the same merge again and compare it with the disk. What differs was written since.

For commits made meanwhile, by an agent or in a terminal:

- Check `HEAD` before and after. A commit in between is noticed too late.
- Hold git's index lock. Holi's own commands need it, and it is left behind when Holi is killed.
- Hold the lock on `HEAD` with a prepared `git update-ref --stdin` transaction. Git lets go of it when
  Holi ends, however it ends.

## Decision

**Opening** (`openInTree` in `apps/desktop/src/main/git.ts`). A pull and a reconcile compute the merge
with the same code. They differ only when it conflicts: a pull stops there, and a reconcile puts it in
the tree. It holds `HEAD`, writes `MERGE_HEAD` first, so nothing is committed from a half-moved tree,
moves the files with `git read-tree -m -u`, and then marks the conflicts in the index. Autosave commits
what it can before that. An edit that is still in the way stops the merge before any file changes, and
sync pauses and names the file.

When the move fails, the merge is taken back in the way described next.

**Abandoning** (`abortMerge`). The merge is computed again from `HEAD` and `MERGE_HEAD`. A file whose
text is the merge's own goes back to `HEAD`. A file somebody wrote since is treated by what it is:

- Not in conflict: it stays as it is on disk, and autosave commits it.
- In conflict: its text is what abandoning throws away. `abortMerge` takes the list of files the person
  agreed to lose. When there is one more, it does nothing and answers with the new list.

Files the merge did not change are never touched, staged or not. Git compares again before it moves
the files, so an edit written after the comparison stops it.

**Whose merge it is.** Holi writes the commit it merges to `holi-reconcile` in the clone's git folder.
Only a merge whose `MERGE_HEAD` is that commit is Holi's to abandon. The same file lets a restarted Holi
show the merge as reconciling, where it used to read as paused with no way on.

## Consequences

The question before abandoning can say exactly what is lost, and main holds to the answer.

A reconcile needs git 2.38, as a merging pull does. It is refused while `.gitignore` is unusable, since
an agent's `git add` would then stage files that must stay out. The memory index is settled from the
merged memories, as in a pull. The conflict markers name the teammate's commit by its id, as after
`git pull`. `rerere` and git's merge hooks do not run when the merge is opened.

Abandoning does not settle the conflict. The next pull would meet it again, so sync stays stopped.

An edited file that was not in conflict keeps the teammate's changes along with the edit. The next
autosave commits both under this person's name, and the later merge meets the same text on both sides.

An edit saved at the moment git writes that same file can still be overwritten, as in ADR 0082.

A conflicting file git wrote only in part, on a full disk, cannot be told from one somebody edited. When
the move fails there, that file stays as it is and may be committed. The history has the whole text.

While `HEAD` is held, for well under a second, a commit in a terminal fails and says that `HEAD` is
locked. It works when run again.

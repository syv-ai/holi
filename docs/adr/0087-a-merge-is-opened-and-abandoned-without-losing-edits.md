# 0087: A merge is opened and abandoned without losing edits

- Status: Proposed. Superseded for ignored files by
  [ADR 0108](0108-preserve-ignored-files.md)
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
- Compute the same merge again and compare it with the disk. Git can give another answer the second
  time, because it reads `.gitattributes` from the disk and the merge may have changed that file. A file
  with conflict markers then looks like somebody's edit.
- Keep what was computed when the merge was opened, and compare the disk with that. What differs was
  written since.

For a merge that stops halfway:

- Write `MERGE_HEAD` before the files move. A half-moved tree then looks like a finished merge. Whoever
  commits it undoes the teammate's work for everybody, without a conflict.
- Write `MERGE_HEAD` last when opening, and remove it first when abandoning. `MERGE_HEAD` then means that
  the whole merge is in the folder.

For commits made meanwhile, by an agent or in a terminal:

- Check `HEAD` before and after. A commit in between is noticed too late.
- Hold git's index lock. Holi's own commands need it, and it is left behind when Holi is killed.
- Hold the lock on `HEAD` with a prepared `git update-ref --stdin` transaction. Git lets go of it when
  Holi ends, also when Holi is killed. When the git process itself is killed or the computer stops, the
  lock stays behind.

For a file git broke while it moved files, because the disk was full or a filter failed:

- Take every file that differs from both sides for somebody's edit. A note git had just deleted then
  counts as deleted by a person. Autosave commits that, and the text is gone for everyone.
- Write down, before files move, whose files are left alone. A file that is not on that list, and is
  now missing or cut short, was broken by git. That is wrong when git refused and moved nothing: then
  a person shortened it.
- Ask git first, with a dry run of the same move. An edit between the dry run and the move is taken for
  damage again.
- Read git's answer to the move itself. Git checks every file before it writes the first one, and a
  refusal has words of its own that no failure while writing uses. They are the same in git 2.38 and
  today.

## Decision

**Opening** (`openInTree` in `apps/desktop/src/main/git.ts`). A pull and a reconcile compute the merge
with the same code. They differ only when it conflicts: a pull stops there, and a reconcile puts it in
the tree. Autosave first commits what it can. Then Holi holds `HEAD` and does these steps in order:

1. It keeps the computed merge as a commit under `refs/worktree/holi-reconcile`: the tree with its
   markers, both parents, and in the message the conflicting names and whether files are moving.
2. It moves the files with `git read-tree -m -u`, and marks the conflicts in the index.
3. It writes `MERGE_HEAD`, and marks the kept merge as whole.

An edit that is still in the way stops the merge before any file changes, and sync pauses and names the
file. Git does not refuse over a deleted file, so Holi looks for those itself. Git's refusal (`MOVED_NOTHING`) means that no file was touched, so Holi only drops the kept merge.
When a step fails in another way, the merge is taken back as described next.

**Abandoning** (`abortMerge`). `MERGE_HEAD` goes first, then the files, then the index, and the kept merge
last. The disk is compared with the kept merge, for every file the merge changed and every conflicting
file. A file whose text is the merge's own goes back to `HEAD`. A file somebody wrote since is treated by
what it is:

- Not in conflict: it stays as it is on disk, and autosave commits it.
- In conflict: its text is what abandoning throws away. `abortMerge` takes the list of files the person
  agreed to lose. When there is one more, it does nothing and answers with the new list.

Before the files move, the kept merge gets the names of the files that stay. When git then stops in the
middle, a file that is not among them and is missing, empty or only the first part of either side's text
is git's own leftover (`isUnwritten`). It is never counted as an edit. Such a merge stays halfway: Holi
commits nothing, the message names the file or what is in its place, and the next try puts the file back
once git can write it, and Holi names it. The same goes for an opening that fails.

Only paths the merge touched are reset in the index. If a staged version on one of
those paths differs from the working file, the merge and HEAD, abandoning waits
until the person saves that version. Resetting the whole index would also lose
staged-only edits on unrelated paths.

Files the merge did not change are never touched, staged or not. Git compares again before it moves
the files, so an edit written after the comparison stops it, also one that made a file shorter or empty.
Nothing has moved then. The kept merge gets the names of all its files except those an earlier try
broke, and Holi compares once more: it keeps the edit, or asks when the file is in conflict.

**Whose merge it is, and whether it is whole.** Nothing else is written down. The rest is read from git
each time (`ownMerge`):

- `MERGE_HEAD` is the commit in the kept merge: Holi's merge is open, and all of it is in the folder.
- There is no `MERGE_HEAD`, and `HEAD` contains the teammate's commit: the merge is finished. The kept
  merge is removed.
- There is no `MERGE_HEAD`, and `HEAD` does not contain it: the merge stopped halfway, or somebody dropped
  it with `git reset` or `git merge --abort`. Holi commits nothing, and asks no agent to finish it.
- `MERGE_HEAD` is another commit: the merge is somebody else's.

A merge that is not whole is taken back when the vault is opened, and before a new one is opened, unless that would throw away text in a conflicting file. Then only Abandon does it, after its question.
Autosave never moves files for it. It goes on by itself once nothing of the merge is left on the disk
(`forgetDroppedMerge`), as after `git merge --abort`.

**Who works on it.** Each opening has an id of its own, kept with the merge. Main remembers which session
was started for that id, and answers a second ask with that session while it still runs. The window only
shows what main answers, since a window forgets this on reload and there may be two asks at once. After
the merge is abandoned, a new opening has a new id, and so gets a new session.

## Consequences

The question before abandoning names the conflicting files somebody wrote in, also a picture taken from the
teammate and a file somebody deleted. Main holds to the answer. After git stopped in the middle, a
conflicting file that is missing, empty or cut short is not in that list. The question then says that
such files may be put back whole.

A finished merge is not checked before it is pushed, so a merge that somebody commits with the conflict
markers still in a file goes to everybody.
[Issue 1638](https://github.com/syv-ai/holi/issues/1638) changes that.

`git reset origin/main` during an open merge makes `HEAD` contain the teammate's commit. Holi then takes
the merge for finished, and autosave commits what is on disk, markers included.

While a merge is open, `git log --all` shows the kept merge. Git removes no object it needs.

A merge that stopped halfway can still be committed in a terminal. That commit has one parent, so the
teammate's change still counts as not merged, and the next pull meets it again. Conflict markers may be in it.

A merge of the same commit that somebody starts by hand while Holi is closed, after dropping Holi's own,
counts as Holi's.

An ignored file in the merge's way is replaced, as in a pull
([ADR 0078](0078-an-unreadable-gitignore-stops-managed-commits.md)). Abandoning then removes it, and its text
is gone.

A reconcile needs git 2.38, as a merging pull does. It is refused while `.gitignore` is unusable, since
an agent's `git add` would then stage files that must stay out. The memory index is settled from the
merged memories, as in a pull. The conflict markers name the teammate's commit by its id, as after
`git pull`. `rerere` and git's merge hooks do not run when the merge is opened.

Abandoning does not settle the conflict. The next pull would meet it again, so sync stays stopped.

An edited file that was not in conflict keeps the teammate's changes along with the edit. The next
autosave commits both under this person's name, and the later merge meets the same text on both sides.

An edit saved after git's own check, while it writes the files, can still be overwritten, as in ADR 0082.
A file deleted between Holi's comparison and that moment comes back, since git writes a missing file
without refusing.

A file somebody deletes, empties or cuts short after git stopped in the middle cannot be told from one
git broke. It comes back whole, and Holi names it: in the Output, and in the window when it was abandoned
there. The same holds when Holi itself is stopped between writing down the move and hearing git's
answer. Text somebody added is never taken for git's.

A git that words its refusal in another way would be taken for one that stopped in the middle. A file
somebody shortened at that moment then comes back whole, with its name. Nothing broken is committed.

A `HEAD.lock` that git left behind stops opening and abandoning. The message names the file, and Holi does
not delete it, since another git command may hold it.

A clone that keeps its references as a reftable cannot open a merge, since git locks all references at
once there. Holi refuses and says so.

While `HEAD` is held, for well under a second, a commit in a terminal fails and says that `HEAD` is
locked. It works when run again.

# 0078: An unreadable .gitignore is left alone and stops autosave

- Status: Accepted. Superseded for ignored files by
  [ADR 0108](0108-preserve-ignored-files.md)
- Date: 2026-12-24

## Context

Opening a vault merges Holi's lines into `.gitignore`. A file that was there but could not be read
counted as missing, so one with only Holi's lines replaced it and the person's own lines were gone.
With a folder at the path the write failed, and the vault did not open. Text that is not UTF-8 was
decoded with replacement characters, and the merge wrote those back.

Leaving the file alone and opening the vault raises a second question: what autosave does without
ignore rules. Two sets of files depend on them.

- Local and secret files (`*.local.*`, `.env`, `.secrets`). `commitAll`
  (`apps/desktop/src/main/git.ts`) leaves these out by their path, whatever `.gitignore` says.
- Everything else the person's lines keep out of git. Only git's reading of `.gitignore` protects
  them. When git cannot read the file it goes on as if there were no rules and lists them as new.

With no read permission git usually refuses the commit, because it also tries to add the changed
`.gitignore` itself. That is a side effect, not a rule, and it does not cover every case. A
`.gitignore` that is a link counts as unusable too, also when the link works: git does not follow it.

A third question is what else a dirty tree stops. When this was decided, a pull waited until the tree was clean. Without
Holi's lines its own local files show as untracked and are never committed, so the tree would never
be clean again, in any clone that has such a `.gitignore`.

## Options considered

- Replace the file, as before. It discards the person's lines.
- Do not open the vault. The person could not read their notes over a file they may be able to
  correct with one command.
- Append Holi's lines to the file's raw bytes. It works for Latin-1, not for UTF-16, and not for a
  file that cannot be opened.
- Leave private paths out when deciding whether the tree is clean. Pulls would go on, but an agent's
  `git add -A` could still stage local files, and OS junk would be committed.
- Write Holi's lines to `.git/info/exclude` as well. It covers Holi's lines whatever state
  `.gitignore` is in, and not the person's.
- Turn a `.gitignore` that is a working link into a file when the vault opens. It commits a change
  nobody asked for, which conflicts with a teammate who corrected the link in another way.
- Open the vault and refuse to autosave until git can use the file.

For pulls while autosave is stopped, with uncommitted edits in the tree:

- Do not pull. A teammate's correction would never arrive.
- Pull. Git refuses with the tree untouched when an incoming change meets an uncommitted edit
  ([ADR 0082](0082-a-merge-is-computed-before-files-change.md)).

For files that no commit holds, when a merge brings something to their path:

- Leave it to git. It guards untracked files, not ignored ones. `--no-overwrite-ignore` closes that
  for a fast-forward, and a three-way merge does not read the flag.
- Refuse for every ignored file. Once somebody commits a `.DS_Store`, nobody who has one pulls again.
- Refuse for local and secret files, which Holi knows by their path.

## Decision

Holi's lines in `.git/info/exclude`, no autosave until git can use the file, and pulls that go on.

Seeding leaves a merged file it cannot read as it is, logs the failure to the console and seeds the
rest (`runMerges` in `apps/desktop/src/main/vault/seed/seed.ts`). A `.gitignore` that is a link is left
as it is too, wherever it leads ([ADR 0080](0080-seeding-stays-inside-the-vault.md)).

Every open adds Holi's lines to the clone's `.git/info/exclude`
(`apps/desktop/src/main/vault/ignore-rules.ts`) and keeps what is there. The file is never synced
and ranks below `.gitignore`. It is done apart from seeding, which is skipped while the tree is
dirty or the default branch cannot be verified. An exclude file that is itself a link is left alone,
because it may be shared with other repositories. A failure here goes to the console and the vault
opens.

`commitAll` refuses while `.gitignore` is there and git cannot use it: it cannot be opened, or it is
a folder, another special file or any link. `status` reports the same check, so sync shows as paused
with the reason and clears when the file is corrected. Pulls go on, because the correction may be what
they bring, and in that state they never overwrite an ignored file (`mergeThenMove` in `apps/desktop/src/main/git.ts`). A reconcile that would conflict is refused in that state ([ADR 0087](0087-a-merge-is-opened-and-abandoned-without-losing-edits.md)).

Every merge Holi runs sets `merge.autoStash=false`, so that git setting cannot make a pull move
uncommitted edits aside and leave conflict markers in a note. It is a setting and not the
`--no-autostash` flag, because an older git refuses a flag it does not know.

**A merge does not start when it would lose a file no commit holds.** Before every merge
(`lostToMerge` in `apps/desktop/src/main/git.ts`) Holi compares what arrives with the disk and refuses
in two cases, whether or not `.gitignore` is usable:

- A local or secret file is in the way: something arrives at its path, a file replaces a folder that
  holds it, or a folder replaces it. Names are compared without regard to case. In a pull without a
  conflict, a file with exactly the content that arrives is not in the way. With a conflict it is, because
  git starts no reconcile over it.
- A file deleted here, with the deletion not committed yet, was changed on the remote. Git restores
  such a file without a word. There is one exception, for a local file that git tracks: a pull or
  a reconcile brings it back, and after a pull the activity log says so. Holi never commits that
  deletion, so refusing would stop every later pull.

The refusal names the files in the sync item's tooltip. A pull reads what arrives from the finished
merge, so a file that git moves along with a folder renamed here is checked at the path it ends up at.
A reconcile checks before it merges, and runs with `merge.directoryRenames=false` when a local or
secret path arrives, so that git moves no such file to a path that was not checked.

**A local or secret file does not stay staged.** While one is, `commitAll` refuses every commit, so each
pull starts by unstaging them, also offline, unless a merge is open. Holi stages one itself for the
moment a pull moves past a file that already has the arriving content, and git or Holi can be killed in
that moment. The file on disk stays as it is. An agent's own `git add -f x.local.md` is
undone too when a pull runs before or during its commit. A staged `git rm --cached x.local.md` stays.

A missing `.gitignore` is not a fault. Neither is one that is not UTF-8: git matches its bytes, so
the person's Latin-1 lines work. Autosave goes on.

Committing one held-back file with **Commit anyway** is not refused: the person named the file.

## Consequences

Edits stay on disk, uncommitted and unpushed, until the file is corrected. Commits made
before that are still pushed, unless the remote has commits this clone lacks.

Leaving a vault is refused while sync is paused over `.gitignore`, as it is for every other pause.

If the pull that brings the correction also changes a file with uncommitted edits, git refuses all
of it, and the file has to be corrected in that clone.

A clone that has its own copy of a local or secret file somebody committed pulls nothing until that
copy is moved or renamed, or the file is gone from the remote. An uncommitted deletion that meets a
remote change waits for the next commit, so while autosave is stopped it waits for the `.gitignore`.

Other ignored files are replaced, except while `.gitignore` is unusable.

The check runs just before the files move, not while they do. A file deleted in between comes back. An
ignored file made in between is kept by a pull, which then passes `--no-overwrite-ignore`, unless
another untracked file such as `.DS_Store` is in the way at the same time. A reconcile has no such flag.

A `.gitignore` in UTF-16 is one git reads no rules from. Holi's lines still hold, the person's never
did, and autosave does not stop for it.

`.gitignore` is checked before git stages the files, not while it does, so a change to it in between is
not seen.

A commit made outside `commitAll`, by the agent or in a terminal, is not checked.

Only the `.gitignore` at the vault's root is checked, not one in a folder. A pipe at that path makes
git itself wait, so such a vault does not open; git cannot carry a pipe to another clone.

# 0078: An unreadable .gitignore is left alone and stops autosave

- Status: Proposed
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
`.gitignore` itself. That is a side effect, not a rule. With a folder at the path it commits.

## Options considered

- Replace the file, as before. It discards the person's lines and then commits what they kept out.
- Do not open the vault. The person could not read their notes over a file they may be able to
  correct with one command.
- Write Holi's lines to `.git/info/exclude` meanwhile. It covers Holi's lines, which autosave does
  not need, and not the person's.
- Open the vault and refuse to autosave until the file can be read.

## Decision

Seeding leaves a merged file it cannot read as it is, logs the failure and seeds the rest
(`runMerges` in `apps/desktop/src/main/vault/seed/seed.ts`). `commitAll` refuses while `.gitignore`
is there and cannot be opened: no permission, a folder or a link to nothing. A missing
`.gitignore` is not a fault. Neither is one that is not UTF-8: git reads its bytes, so only seeding
leaves it alone and autosave goes on. Such a file may lack Holi's lines, so a `.DS_Store` can be
committed; local and secret files still cannot.

Committing one held-back file with **Commit anyway** is not refused: the person named the file.

This follows the rule proposed for settings files, that a file Holi could not read is never
written over.

## Consequences

Edits stay on disk, uncommitted and unpushed, until the file is corrected or removed. The activity
log has the reason; no dialog or notice shows it.

A commit made outside `commitAll`, by the agent or in a terminal, is not checked.

Only the `.gitignore` at the vault's root is checked, not one in a folder.

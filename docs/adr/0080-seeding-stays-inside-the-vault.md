# 0080: Seeding stays inside the vault

- Status: Proposed
- Date: 2026-12-24

## Context

Seeding reads and writes vault files by path: merged files, files written once, shipped files, the
seed state, and the copies an update stages. Plugins contribute paths to the same tables. Git
carries symbolic links, so any of these names, or a folder above one, can be a link.

Some people link on purpose, for example `.claude` to another folder of the same vault. What a
merged file holds is committed, so its text may only come from a file that could be committed too.

`.claude/settings.json` carries the hook that asks before an agent sends mail
([ADR 0014](0014-mail-state-and-send-consent.md)). Leaving that file alone has a cost that leaving
another file alone does not.

## Options considered

For which links seeding follows:

- None (`exactPath` alone), as [ADR 0065](0065-holi-follows-no-link-in-a-holi-folder.md) does for a
  Holi's folder. A vault whose `.claude` is a link to its own folder would stop getting its hooks.
- Every link that stays in the vault (`resolveRelative` alone). The vault also holds files that are
  never committed.
- Links that stay in the vault and lead to a place that may be committed.

For a merged file that is any other link:

- Leave the link and log it. The send hook would not be wired at `.claude/settings.json`.
- Replace the link with Holi's own text. At `.gitignore` the lines the link led to would be gone,
  autosave would go on, and files those lines named could be committed.
- Leave it by default, and let the owner of a merged file ask for the replacement.

For a linked folder that leads out: replace it with a real folder, or write nothing below it. A
folder can hold much that Holi knows nothing of.

## Decision

`apps/desktop/src/main/vault/seed/files.ts` holds every file call of seeding, and the step that turns
a linked `.gitignore` into a file ([ADR 0078](0078-an-unreadable-gitignore-stops-managed-commits.md))
uses it too. It adds no containment check of its own: `resolveRelative` says whether a path stays in
the vault, and `exactPath` whether the place it leads to is free of links.

**A link is followed when it leads to an ordinary place in the vault.** It is not followed when it
leads out of the vault, to a local or secret path, to `.holi/state`, or into `.git` or
`node_modules`. A linked file is not read either when git ignores its target. The rule holds for the
path itself and for each folder above it. A link whose target is missing is judged by where it points.

**A write replaces the entry and never writes to a link's target.** Only the folder above is
resolved.

**A merged file that is a link seeding does not follow stays as it is, unless its owner lists it in
`replacesLink`.** The agent lists `.claude/settings.json`: the link becomes a regular file with
Holi's own text, and the target is neither read nor changed. `.gitignore` is not listed, so it stays a
link, and autosave pauses with the reason as ADR 0078 has it.

**Below a linked folder that seeding does not follow, nothing is written.** Each open logs it and
seeds the rest. When `.holi` is such a folder, the vault counts as existing, so no shipped file is
written.

**An update replaces a shipped file that is such a link with the shipped version.** The file is not
merged or staged, since both would use the target's text. Files below such a folder are listed in
the report as `linked`, the summary counts them, and the release is not recorded as complete.

**A hook is wired when its script is there, also through a linked hooks folder.** That asks only
whether a file exists.

**The path is checked again where it is used**, as in ADR 0065: after an open and before the read,
and before the folder is made, the temporary file is written and the rename.

## Consequences

What a person kept in a `settings.json` outside the vault no longer applies to the vault. The link
stays in git history and the target on disk.

With `.claude` a link out of the vault, Holi wires neither the send hook nor its `ask` rules. What
that folder's own `settings.json` says applies. If only the hooks folder is such a link, the `ask`
rules are in place and the hook runs when that folder has the script. Once a real folder is there, the
next open merges the settings and **Update skills** brings the shipped files.

Known limits:

- Node cannot open a file relative to an open folder, so a link that comes and goes between two
  checks is not seen, as in ADR 0065.
- A hard link is a regular file and is read like one.
- Whether git ignores a target is asked of git. When git cannot answer, the target counts as not
  ignored.
- A link inside the vault that leads to a second, broken link counts as leading to nothing. The file
  is left as it is, `.claude/settings.json` included.
- Only seeding follows this rule. Other code that reads vault files has its own.

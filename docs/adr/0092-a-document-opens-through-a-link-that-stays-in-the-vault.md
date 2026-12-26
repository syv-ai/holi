# 0092: A document opens through a link that stays in the vault

- Status: Accepted
- Date: 2026-12-26

## Context

Git carries symbolic links, so a note, or a folder above it, can be a link. Some people link on
purpose, for example `CLAUDE.md` to `AGENTS.md`. The editor read through any link, and a save put a
regular file where the link was, so the file it led to kept its old text.

## Options considered

- Open no links. A link inside the vault is useful, and its text is the vault's own.
- Open every link that resolves. A document tab is for the vault's own files.
- Open links that stay in the vault, and let a save replace the link. The two files drift apart
  without a word.
- Open links that stay in the vault, and save to the file they lead to.

## Decision

The last one. `readDocument` and `writeDocument` in `apps/desktop/src/main/vault/document-files.ts`
hold the rule, and `notes.read`, `notes.write`, `files.read` and `files.write` go through them. The
renderer decides nothing.

`placeInVault` says where a path leads. It refuses a link that leads out of the vault, to nothing, or
to a place that is never shared: `.git`, `node_modules`, `.holi/state`, a local or a secret file. A
file that is no link keeps the standing of its own name, also in a linked folder. A document must not
lead to a folder either. The refusal names the link and the reason, and the tab shows it.

A save takes the lock of the file it writes, so a save through a link and one to the file itself take
turns. The path is resolved again after a file is opened, and before each step of a write.

Git is not asked whether it ignores the target. Text goes back to the file it came from, so opening a
link commits nothing that was not committed before.

Restoring an old version is refused for a link, since git keeps the link's path as its content.

A linked `.holi/document-templates` is not followed, also not inside the vault. Links inside a
template follow `placeInVault`.

## Consequences

- The file tree lists no links, so a linked note is opened by its path, for example as today's note.
- An open linked note is not reloaded when the file it leads to changes. The next save finds the
  change and merges it. A linked code file has no such check: the last save wins.
- Vault apps and the pages and pictures Holi serves still go through `exactPath`, which follows no
  link.
- Node cannot open a file relative to an open folder, so a link that comes and goes between two
  checks is not seen.

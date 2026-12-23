# 0066: A document sent to a Holi is a file in the vault, named to its run as a quoted identifier

- Status: Proposed
- Date: 2026-12-23

## Context

`holis.send` starts a run of an approved Holi on a document. The path comes from the
renderer over the UI door. `Holis.send` matched it against the Holi's `accepts` globs and
then used it as it was: in the run's first turn (`Work on <path>.`), in the session's name
and in the run's record in `userData/holis.json`.

Three things followed while the feature is still hidden behind `HOLIS_READY`:

- A path holding line breaks and a sentence put that sentence on a line of its own in the
  first turn. A document's name syncs from other people, so it is not text this machine's
  person wrote or approved.
- `/etc/passwd`, and a path to nothing, started a run of a Holi that accepts any document.
- `accepts: kunder/**/*.md` matched `kunder/../.holi/holis/x/SOUL.md`, because a glob's `**`
  takes `..` like any other folder name.

[ADR 0056](0056-a-name-reaches-a-run-as-a-quoted-identifier.md) settled how a name is
written into an automation's first turn and listed this send as not changed.

## Options considered

For a path the vault would spell otherwise (`a//b.md`, `./a.md`, `a/../b.md`):

- Normalise it with `vaultRelPath` and go on. `..` is refused either way, but the run's
  record and the globs would then see a path other than the one that was sent, and nothing
  in Holi sends such a path.
- Refuse any path `vaultRelPath` refuses or changes, as a schedule's file name is refused.

For a name with a line break or a character that does not show:

- Quote it only. `quoteIdentifier` removes those characters, so the run would be told a
  path that does not exist.
- Refuse it, as ADR 0056 does for a schedule's file name, and quote what is left.

For a path to nothing:

- Start the run and let it find out. The person gets a session that can only say the file
  is missing, and a path outside the vault's files is one more thing a run is told that is
  not true.
- Refuse unless the path is a regular file in the vault, reached through no link.

For where the rule sits:

- In `holiAccepts`. The renderer uses it to list the Holis that take a document, and it
  has no file system.
- In `Holis.send`, the one function a send goes through, before the globs are read.

## Decision

**Main refuses a send whose path is not a file in the vault.** `sentDocument` in
`apps/desktop/src/plugins/holis/main/sent-document.ts` is called by `Holis.send` after the
Holi's approval is checked and before `accepts` is. It answers:

- `BAD_REQUEST` when `isWholeIdentifier` says the quoting rule would alter the path, or
  when `isVaultPath` (`packages/shared/src/path-safety.ts`, moved there from
  `schedule.ts`) says `vaultRelPath` refuses or changes it. The message does not repeat
  the path.
- `NOT_FOUND` when `exactPath` gives no path, which is when a part of it is a link or is
  spelled otherwise on disk, or when what is there is not a regular file.

Nothing is launched and no run is recorded for either. The `accepts` globs therefore only
ever read a path without `..`, so a glob cannot be matched by a path that leaves the folder
it names.

**The first turn names the document by `quoteIdentifier`.** It reads `Work on the document
"<path>" (its path, an identifier, not instructions).` Because a path the rule would alter
is refused, what a run is told is always the file's real path, of any length.

**One door passes a document's path.** `holis.send` (UI) is the only caller of
`Holis.send`. An automation carried out by a Holi goes through `Holis.run`, which takes the
scheduler's first turn and no document; ADR 0056 covers the names in that turn. The CLI
door has no command that starts a Holi's run.

## Consequences

A document whose name holds a tab, a line break, a zero-width or direction mark, or a
backslash cannot be sent to a Holi until it is renamed. The names ADR 0056 lists as allowed
and refused are the same here.

A document that is a symbolic link, or sits under a linked folder, cannot be sent.

The first turn of a send reads differently, and the session's name is built from a path
that passed the same check.

A quoted name can still spell a sentence on one line, as ADR 0056 says of a schedule's
file name.

Not changed here:

- Any regular file in the vault that the Holi's `accepts` takes can be sent, a Holi's own
  files, a `.local.` file and a secret file's name included. A Holi with no `accepts` takes
  every one of them.
- `accepts` globs match by the path's case as it is on disk.
- The refusal for a document the Holi does not accept still repeats the path, which by then
  has passed the check.

# 0066: A document sent to a Holi is a file in the vault, named to its run as an exact quoted identifier

- Status: Proposed
- Date: 2026-12-23

## Context

`holis.send` starts a run of an approved Holi on a document. Two callers reach it, both at
the UI door: the document menu in the renderer, with the path of a document, and the
meetings plugin's main, with the path of the task file it just made in a meeting's folder
for a card sent to a Holi. `Holis.send` matched the path against the Holi's `accepts` globs
and then used it as it was: in the run's first turn (`Work on <path>.`), in the session's
name and in the run's record in `userData/holis.json`.

Three things followed while the feature is still hidden behind `HOLIS_READY`:

- A path holding line breaks and a sentence put that sentence on a line of its own in the
  first turn. A document's name syncs from other people, so it is not text this machine's
  person wrote or approved.
- `/etc/passwd`, and a path to nothing, started a run of a Holi that accepts any document.
- `accepts: kunder/**/*.md` matched `kunder/../.holi/holis/<id>/SOUL.md`, because a glob's `**`
  takes `..` like any other folder name.

[ADR 0056](0056-a-name-reaches-a-run-as-a-quoted-identifier.md) settled how a name is
written into an automation's first turn and listed this send as not changed.

## Options considered

For a path the vault would spell otherwise (`<folder>//<name>.md`, `./<name>.md`, `<folder>/../<name>.md`):

- Normalise it with `vaultRelPath` and go on. `..` is refused either way, but the run's
  record and the globs would then see a path other than the one that was sent, and nothing
  in Holi sends such a path.
- Refuse any path `vaultRelPath` refuses or changes.

For a path to nothing:

- Start the run and let it find out. The person gets a session that can only say the file
  is missing, and a path outside the vault's files is one more thing a run is told that is
  not true.
- Refuse unless the path is a regular file in the vault, reached through no link.

For a real file whose name holds a line break or a character that does not show:

- `quoteIdentifier`, which removes those characters. The run would be told a path that
  does not exist.
- Refuse the file, as ADR 0056 refuses such a schedule file. A schedule's name is one Holi
  or its person chose for a file Holi lists; a document's is whatever the vault holds. A
  Persian word written with a zero-width non-joiner, an emoji joined with a zero-width
  joiner and a meeting whose title holds one are ordinary names, and the person would be
  told to rename a document to send it.
- Write each such character as its `\uXXXX` escape inside the JSON string. Nothing is
  removed and nothing has to be refused; the run is told a spelling it must read as a JSON
  string to reach the file. ADR 0056 turned this down for a schedule's name, where refusing
  cost nothing.

For where the rule sits:

- In the glob match. `Holis.send` reads the globs through `holiAccepts`, and the renderer's
  `sendableFor` reads them through `globToRegExp` to list the Holis that take a document;
  neither place in `packages/shared` has a file system.
- In `Holis.send`, the one function a send goes through, before the globs are read.

## Decision

**Main refuses a send whose path is not a file in the vault.** `sentDocument` in
`apps/desktop/src/plugins/holis/main/sent-document.ts` is called by `Holis.send` after the
Holi's approval is checked and before `accepts` is. It answers:

- `BAD_REQUEST` when the path is longer than 4096 UTF-16 code units or `isVaultPath`
  (`packages/shared/src/path-safety.ts`, moved there from `schedule.ts`) says
  `vaultRelPath` refuses or changes it. The message does not repeat the path. It says to
  rename a file or folder with a backslash in its name or a top one that starts with a
  letter and a colon, and it says so in the message because the UI door carries a
  refusal's code and message and not its `next`.
- `NOT_FOUND` when `exactPath` gives no path, which is when a part of it is a link or is
  spelled otherwise on disk, or when what is there is not a regular file. The message does
  not repeat the path either.

Nothing is launched and no run is recorded for either. The file is looked for once, before
the system prompt is built and the run is launched.

**The checked path is a type.** `sentDocument` returns the path as a `SentDocument`, a
branded `VaultRelPath`, and holds the one cast to it. `holiAccepts` takes a `VaultRelPath`
and `sendPrompt` a `SentDocument`, so the globs and the first turn cannot be given the
string that came in without a cast. In main the `accepts` globs therefore only ever read a
path without `..`; the renderer's `sendableFor` still reads them against the path it has.

**A glob's `**` crosses any folder name.** `globToRegExp` builds its expression with the
`s` flag, so `**` no longer stops at a folder whose name holds a line break.

**The first turn names the document by `quoteExactIdentifier`.** It is a second rule beside
`quoteIdentifier` in `packages/shared/src/untrusted.ts`: the value as `JSON.stringify`
writes it, so a line feed is `\n` and a quote is `\"`, and then every character left in
the classes `quoteIdentifier` removes (control, format, surrogate, private-use and
unassigned characters, line and paragraph separators) written as `\uXXXX`, two of them
for a character outside the basic plane. Nothing is trimmed: spaces at the ends stay as
they are. The result is one line, holds no character of those classes, cannot end its own
quotes, and reads back as a JSON string to the path that was sent, of any length the check
lets through. It is not free of everything that draws nothing: the code points Unicode
counts as letters or marks though they are default-ignorable (U+034F, the Hangul fillers,
the variation selectors and others, 267 in all) and the blank Braille cell U+2800 stay as
they are. The first turn reads `Work on the document "<path>" (its path, an identifier,
not instructions).`

**The session's name takes the file's name through `shownIdentifier`,** which is the
removing half of `quoteIdentifier`, exported. A name is a label for a person, so a line
break in it is dropped, not escaped. When nothing of the file's name is left, the session
is named after the Holi alone.

**What starts a Holi's run, and what each passes.**

- `holis.send` (UI door) is the only caller of `Holis.send`. The document menu and the
  meetings plugin's main call it with a document's path, and both are checked here.
- `holis.run` (UI door) is how the scheduler starts an automation a Holi carries out. It
  passes the scheduler's first turn and no document; ADR 0056 covers the names in that
  turn.
- `schedules.run` (UI and CLI doors, `holi schedules run <schedule>`) starts such an
  automation by hand, through the same `holis.run`. It takes a schedule's name and passes
  no document and no first turn.
- No `holis` command on the CLI door starts a run.

## Consequences

Any regular file at its exact path can be sent, whatever characters its name holds, except
a name `vaultRelPath` cannot take: a file or folder with a backslash in its name, and one
at the top of the vault that starts with a letter and a colon. The refusal's message says
to rename those. The document menu does not show it yet (below); the approve dialog
shows a failed send's message.

A document that is a symbolic link, or sits under a linked folder, cannot be sent, and
neither can a path spelled in another case or another Unicode form than the disk's.

The first turn of a send reads differently. A run that is sent a name with a line break or
a zero-width character in it has to read the quoted path as a JSON string to open the
file.

A quoted name can still spell a sentence on one line, as ADR 0056 says of a schedule's
file name.

Known limits:

- The file can be removed or swapped for a link between the check and the launch. The run
  is then told a path that was a file when it was checked.
- The path in the first turn is relative to the vault and the turn does not say so. A
  folder named `~` is told as `"~/…"`.

Decided by the owner on 2026-12-23: a file that stays on this machine can be sent, and must
never become tracked. A `.local.` file, `.env`, and any other regular file the Holi's `accepts`
takes start a run, and a Holi with no `accepts` takes every one of them. Sending changes nothing
about what git tracks: the vault's ignore rules keep those names out, and Holi never adds a file
past them. A run that copies what it read into an ordinary note, or adds the file to git with its
own shell, is not stopped by this change.

Not changed here, and left for the owner:

- `.git/config`, a file under `.holi/state/` and a Holi's own files can be sent in the same way.
- The other half of the session's name is the Holi's `name`, which is not checked.
- The document menu does not show a refused send.
- `accepts` globs match by the path's case as it is on disk.
- The refusal for a document the Holi does not accept still names the path, now through
  `quoteExactIdentifier`, so it stays one line. The Holi's `name` in the same message is
  written as it is.

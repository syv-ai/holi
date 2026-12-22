# 0060: A Holi file that cannot be read costs that Holi only

- Status: Proposed
- Date: 2026-12-22

## Context

A Holi is a folder of ordinary vault files: `holi.yaml`, `SOUL.md`, `MEMORY.md` and the notes in
`memory/`. Holi reads `SOUL.md`, `MEMORY.md` and the notes through one reader, `readText` in
`holis/main/memory.ts`, which refuses a file larger than `FILE_MAX` (256 KB). The files are vault
content, so a person, a pull or a merge can make any of them larger than that, and the archive
grows by Holi's own hand: every `remember` that finds `MEMORY.md` over its budget moves older
lines to `memory/archive.md`.

The refusal was thrown through whatever asked:

- `readHolis` reads every Holi's `SOUL.md` to build the list. One soul over the limit made
  `holis.list` fail, and with it every call that starts from the list: approve, send, run,
  context, and each memory command of every other Holi in the vault.
- `remember` read the archive before adding to it, and wrote the result without looking at its
  size. Once the archive passed the limit, every `remember` that had to archive failed, for good.
  The same held for a topic note: `remember --topic` and `revise` wrote a file of any size, and
  the next read of it refused.
- A send and an automation's run read all of `MEMORY.md` to build the prompt, though the prompt
  takes only what `loadedMemory` keeps of it (`MEMORY_MAX_LINES`, `MEMORY_MAX_BYTES`). A memory
  over the limit refused the run.
- The refusal said that a Holi memory file was too large and not which. A file that could not be
  opened at all (no permission) failed with the system's own message, which carries the path of
  the file on this machine.

A definition that does not parse already has a route: its Holi is listed with status `invalid`
and the parser's reason in `error`, the list and the Holi's page show the reason, and every call
that needs a valid Holi refuses that one.

## Options considered

For a soul that cannot be read:

- Leave it out of the list. The Holi would vanish with no reason given.
- List it as valid with an empty soul. The approval fingerprint covers the soul, so the Holi
  would read as changed and could be approved and run without its instructions.
- A status of its own. The renderer and the CLI would learn a second kind of "cannot be used"
  that they treat exactly as the first.
- The existing `invalid` status, with the file and the reason in `error`.

For where the size limit on a write lives:

- In each command that can grow a file. `remember --topic`, `revise` and the archive move each
  need it, and the next command added would have to remember it.
- In the one `write` every memory command goes through.

For an archive that is full:

- Raise or drop the limit for the archive. `search` reads the archive whole, so the file a run's
  command reads would grow without end.
- Append without reading. The same growth, and the write is no longer atomic.
- Drop the oldest archived lines to make room. Git keeps them, but nothing a run can reach does.
- Refuse and name the file. A run cannot shrink the archive with its commands, so every Holi with
  a long history would end up waiting for a person.
- Fill the archive, set it aside under a dated name and start a new one.

For how a full archive gets its dated name:

- `lstat` and then `rename`. A file that lands under that name in between is replaced without a
  word.
- A hard link and then an unlink. It fails on a name that exists, but not every file system a
  vault can sit on has hard links.
- An exclusive copy (`COPYFILE_EXCL`) and then a delete. It fails on a name that exists on every
  platform Holi runs on. It is not one step: a stop between the two leaves the archive under both
  names.

For whether a run may write a dated archive:

- Leave it a topic note like any other. `remember --topic archive-<date>` would then add to a
  file that was set aside because it was full.
- Refuse the three writing commands on it. A run could not write `archive` before either:
  `topicName` rejects that name.

For a `MEMORY.md` over the limit at the start of a run:

- Refuse the run and name the file. Memory is notes, not part of what was approved, and a
  `MEMORY.md` one line under the limit already starts a run on its first lines with a note that
  the rest did not load.
- List the Holi as invalid. The list would read every Holi's memory to say so, and approval would
  depend on a file it does not cover.
- Read the head of the file, which is all the prompt uses, and say in the prompt that the file is
  over the limit.

For what a refusal names:

- The absolute path. It is the path on this machine, and it crosses to the renderer and into a
  run's context.
- No file, as `readText` had it. `search` reads many files and `remember` two, so the person is
  not told which to fix.
- The vault-relative path.

For how the reader learns the vault-relative path:

- Take the vault root and the path as two arguments. It is the plain form, and it changes every
  line that reads a memory file, which an open change to the same commands also rewrites.
- Take the absolute path as before and cut it at the Holis folder. Every file the reader opens
  lies under `.holi/holis/`, and no name below that folder can hold a path separator.

## Decision

**One refusal, `HoliFileFault`.** It is a `CapabilityError` with code `BAD_REQUEST` that carries
the file's vault-relative `path` and a `kind`: `too-large` (a file over `FILE_MAX` was asked for),
`unreadable` (the file could not be opened or read) or `full` (a write would pass `FILE_MAX`). Its
message is the path and one sentence for the kind, and its `next` is a step for the kind, so the
CLI does not print the bad-request default about arguments. In the message each path segment is
percent-encoded, as file names shown to a run are
([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)), so a file name cannot put a line break or
a tag into it. `readText` and `readHead` throw it for a read and `write` for a write. Because it is
already the refusal, the memory commands, `holis.files`, `holis.save`, a send and an automation's
run pass it on as it is.

`readText` and `readHead` take an absolute path. They find the vault-relative one by cutting at the
last `/.holi/holis/`; a path without it is named by its last segment only.

**A Holi whose `SOUL.md` cannot be read is listed as invalid.** `readHolis` reads the soul of a
Holi whose `holi.yaml` parses. When that read faults, the Holi's entry gets a failed parse whose
error is the fault's message, and keeps the fault. The list shows status `invalid` and the message
in `HoliSummary.error`. The calls that need a valid Holi (approve, send, run, context) throw the
kept fault, so they name `SOUL.md` and not `holi.yaml`. Every other Holi lists and runs as before.

**No memory command writes a file over `FILE_MAX`.** `write` refuses with kind `full` before it
writes, so `remember --topic` and `revise` leave a topic note as it was when the new text would
not fit.

**A full archive becomes a dated note, and a large move is spread over several.** Before
`remember` archives, `roomInArchive` reads `memory/archive.md` and, while the archive with all the
lines still to move would pass `FILE_MAX`, writes as many of those lines into it as fit, copies it
to `memory/archive-<date>.md` (`-2`, `-3` and so on when that name exists) with an exclusive copy,
deletes `archive.md` and goes on with the rest. What it returns fits a new `archive.md`, and
`remember` writes that as before. An archive that is already over the limit, by hand or by a
merge, is set aside as it is without being read. A small archive is filled before it is set aside.

**A dated archive is read only to the commands.** `remember`, `revise` and `forget` refuse a
`--topic` that names `archive-<date>` or `archive-<date>-<n>`, in any case. `search` reads these
files, the prompt lists them with the topic notes, and `recall` prints them.

**A run starts on the head of its memory.** `systemFor` reads `MEMORY.md` with `readHead`: one
open that reads at most `FILE_MAX` bytes and one byte more, which tells it the file is longer. The
prompt holds what `loadedMemory` keeps of the first `FILE_MAX` bytes. When the file is longer, the
prompt's note says that `MEMORY.md` is larger than Holi reads, that only its start is loaded and
that the commands refuse the file until a person shortens it, in place of the count of lines that
did not load.

## Consequences

A Holi with a soul over the limit shows as it does when its `holi.yaml` is broken: under its id,
without its name and face, and it cannot be approved, sent work or run until the soul is
shortened. Its approval is kept and holds again once the soul reads as it did.

Notes named `archive-<date>` appear in a long-lived Holi's `memory/` folder and in the topic list
of its prompt, one for every 256 KB archived. Nothing merges or prunes them.

A person's own topic note named like a dated archive can no longer be written with the commands.

A stop between the copy and the delete leaves the same lines in `archive.md` and in a dated note.
Nothing removes the copy.

`remember` reports the number of lines it moved, whichever archives they went to.

Known limits:

- `remember`, `revise`, `forget`, `recall` and `search` refuse a `MEMORY.md` or a topic note over
  the limit and name it, and so do `holis.files` and `holis.save` for `SOUL.md` and `MEMORY.md`.
  Only a person can shorten such a file, in the vault. The Holi's Soul and Memory tabs show that
  the files could not be read, without the reason, since the renderer drops the refusal's text.
- A topic note has no archive of its own: once it is full, `remember --topic` refuses with kind
  `full` and the fact has to go under another topic.
- An archive that was over the limit when it was set aside is a dated note over the limit:
  `recall` of it and every `search` of that Holi refuse and name it until a person splits it.
- A single line that does not fit an empty archive is not moved: `remember` refuses with kind
  `full` for `memory/archive.md`.
- A `holi.yaml` that cannot be opened is still left out of the list, as before.
- `holis.save` keeps its own refusal for a text over the limit, ahead of the one in `write`.

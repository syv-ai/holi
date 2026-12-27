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
- An exclusive create: `copyFile` with `COPYFILE_EXCL` for a file that is not read, `writeFile`
  with the `wx` flag for text. Both fail on a name that exists.

For a `remember` that fails part of the way:

- Write as it goes and leave the rest to the next call. A refusal that comes after the archive
  was written repeats the write at every retry, and a set-aside that copies and then deletes
  leaves another copy each time the delete fails.
- Decide every refusal first, never delete, and make each step safe to repeat.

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

- Take the absolute path and cut it at the Holis folder. It works out, from a string, a path the
  caller already holds.
- Take the vault root and the vault-relative path, as `write` does.

For how the reader opens a file:

- `lstat` and then read. A link or a named pipe swapped in between is followed or waited on.
- One open that refuses a link and does not wait, then `fstat` on what was opened.

For the code of the refusal:

- `BAD_REQUEST`. The CLI adds the command's usage line to it, and nothing about the arguments
  was wrong.
- `UNAVAILABLE`, as the Google and browser plugins code a read that failed.

## Decision

**One refusal, `HoliFileFault`.** It is a `CapabilityError` with code `UNAVAILABLE` that carries
the file's vault-relative `path` and a `kind`: `too-large` (a file over `FILE_MAX` was asked for),
`unreadable` (the file could not be opened or read), `full` (a write would pass `FILE_MAX`) or
`unwritable` (a write, or a step of setting an archive aside, failed).
[ADR 0065](0065-holi-follows-no-link-in-a-holi-folder.md) adds `linked` and `spelled`, and moves
the readers and the one write, now `writeText`, to `holis/main/files.ts`. Its message is the path and
one sentence for the kind, and its `next` is a step for the kind, which ADR 0065 lets `full`
choose by the file. The CLI prints its usage line
only under `BAD_REQUEST`, so none follows these. In the message each path segment is
percent-encoded, as file names shown to a run are
([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)), so a file name cannot put a line break or
a tag into it. `readText` and `readHead` throw it for a read and `writeText` for a write. Because it is
already the refusal, the memory commands, `holis.save`, a send and an automation's run pass it
on as it is. `holis.files` instead returns independent file-specific refusal details for the
settings page, so one unreadable file does not hide the others.

**The readers take the vault root and the vault-relative path**, and open the file once, read
only, with `O_NOFOLLOW` and `O_NONBLOCK` where the platform has them. They then ask the open
handle what it is and read only a regular file, at most `FILE_MAX` bytes and one byte more. A
missing file reads as empty. A folder, a link and a named pipe are refused
([ADR 0065](0065-holi-follows-no-link-in-a-holi-folder.md)).
`readHead` answers the first `FILE_MAX` bytes and whether there were more; `readText` is
`readHead` that refuses with kind `too-large` when there were.

**A Holi whose `SOUL.md` cannot be read is listed as invalid.** `readHolis` reads the soul of a
Holi whose `holi.yaml` parses. When that read faults, the Holi's entry gets a failed parse whose
error is the fault's message, and keeps the fault. The list shows status `invalid` and the message
in `HoliSummary.error`. The calls that need a valid Holi (approve, send, run, context) throw the
kept fault, so they name `SOUL.md` and not `holi.yaml`. A `holi.yaml` that does not parse keeps
its own reason, and its soul is not read. The settings page reads `SOUL.md` and `MEMORY.md`
independently: a refusal names the affected file and its recovery step, while a readable file
remains available to edit. A topics-directory refusal is shown on the memory page without
blocking `MEMORY.md`. Every other Holi lists and runs as before.

**`writeText` refuses text over `FILE_MAX`.** It refuses with kind `full` before it writes, so
`remember --topic` and `revise` leave a topic note as it was when the new text would not fit.

**Redaction comes before the size is measured.** `writeMemory` redacts the added lines
([ADR 0058](0058-one-secret-detector-and-memory-redaction-in-main.md)) and hands the result to
`writeText`, which holds the one size refusal: `writeMemory` and `holis.save` have none of their own.
`remember` redacts the lines it moves (`redactedLines`) before `archiveMoved` groups them.
The complete serialized archive candidate then goes through occurrence-aware changed-line
redaction against its previous text, including an old final line changed by trimming trailing
spaces. Unchanged legacy occurrences stay untouched. Group sizes account for that redaction,
and every complete candidate is measured before the first write. No moved line reaches an
archive in plain, and a mark longer than its secret is counted. It measures what stays in
`MEMORY.md` as `writeMemory` will write it. A retry recognises a moved line by its redacted,
archived form.

**`remember` decides its refusals before its first write.** With the lines to move known, it
refuses with kind `full` for `MEMORY.md` when what stays would not fit, and `archiveMoved` refuses
with kind `full` for `memory/archive.md` when one of the lines would not fit an empty archive.
Nothing has been written at either point.

**A full archive is kept under a dated name, and a large move is spread over several.**
`archiveMoved` first drops the lines that `archive.md` or one of today's dated archives already
holds in their archived form, which is what makes a retry safe. It then sorts the rest into
groups (`archiveGroups`): the first takes every line that still fits `archive.md` as it is, each
later one fills an empty archive. With one group, the lines are added to `archive.md` and that is
all. With more:

1. the first group, when it has lines, is written into `archive.md`;
2. `archive.md` is copied to `memory/archive-<date>.md` (`-2`, `-3` and so on when that name is
   taken) with an exclusive copy, unless one of today's dated archives is a verified regular
   file with the same bytes and a different filesystem identity. Links and nonregular entries
   occupy a name but never count as a preserved copy; hashing opens without following a link
   where supported and checks the opened file against its directory entry;
3. every group but the last is created as a dated archive of its own, exclusively;
4. the last group replaces `archive.md` in one atomic write.

Nothing is deleted on the way: the old `archive.md` is replaced only by step 4, after its copy
exists. An `archive.md` that is already over the limit, by hand or by a merge, is not read: its
first group is empty and step 2 copies it as it is. The names are built and recognised in one
place, `memoryArchiveAside` and `memoryArchiveAsideDate` in `packages/shared/src/holi-memory.ts`.

**A dated archive is read only to the commands.** `remember`, `revise` and `forget` refuse, with
`BAD_REQUEST`, a `--topic` that `memoryArchiveAsideDate` recognises: `archive-<date>` or
`archive-<date>-<n>`, in any case. `search` reads these files, the prompt lists them with the
topic notes, and `recall` prints them.

**A run starts on the head of its memory.** `systemFor` reads `MEMORY.md` with `readHead`, and the
prompt holds what `loadedMemory` keeps of that. When the file is longer than `FILE_MAX`, the
prompt's note says that `MEMORY.md` is larger than Holi reads, which part of it is loaded and
that the commands refuse the file until a person shortens it, in place of the count of lines that
did not load. Which lines `loadedMemory` keeps, and so what the note says is loaded, is in
[ADR 0071](0071-a-holis-memory-keeps-its-budget-and-its-dates.md). Since that record
`revise` fits the budget too: what this one says of `remember` and the archive holds for a
`revise` of `MEMORY.md` as well.

## Consequences

A Holi with a soul over the limit shows as it does when its `holi.yaml` is broken: under its id,
without its name and face, and it cannot be approved, sent work or run until the soul is
shortened. Its approval is kept and holds again once the soul reads as it did.

Notes named `archive-<date>` appear in a long-lived Holi's `memory/` folder and in the topic list
of its prompt, one for every 256 KB archived. Nothing merges or prunes them.

A person's own topic note named like a dated archive can no longer be written with the commands.

`remember` reports the number of lines that left `MEMORY.md`, whichever archives hold them.

A refusal of these kinds reaches the renderer as a failed precondition, which is what
`UNAVAILABLE` maps to, where the too-large one was a bad request before.

Known limits:

- The copy of an `archive.md` that was already over the limit is a dated archive over the limit.
  It is the one file over `FILE_MAX` these commands create. `recall` of it and every `search` of
  that Holi refuse and name it until a person splits it.
- A retry is safe on the same day only. The lines are recognised by their archived form, which
  ends in the date, and only today's dated archives are looked at. A `remember` that failed
  yesterday after it archived archives those lines again today.
- A stop of the process in the middle of an exclusive create leaves a dated archive with part of
  its text. The next call does not recognise the cut line and archives it again, and a part copy
  of `archive.md` is not recognised as its copy, so another is made.
- The exclusive copy and the exclusive create were tried on macOS only. Node documents both flags
  for every platform it runs on.
- `remember`, `revise`, `forget`, `recall` and `search` refuse a `MEMORY.md` or a topic note over
  the limit and name it, and so do `holis.files` and `holis.save` for `SOUL.md` and `MEMORY.md`.
  Only a person can shorten such a file, in the vault. The Holi's Soul and Memory tabs show that
  the files could not be read, without the reason, since the renderer drops the refusal's text.
- A topic note has no archive of its own: once it is full, `remember --topic` refuses with kind
  `full` and the fact has to go under another topic.
- A `MEMORY.md` with a dated line that fits no archive refuses every `remember` that has to move
  that line, until a person shortens it.
- A `holi.yaml` that cannot be opened was left out of the list. ADR 0065 lists its Holi as
  invalid.

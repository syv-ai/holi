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
- A send and an automation's run read all of `MEMORY.md` to build the prompt, though the prompt
  takes only what `loadedMemory` keeps of it (`MEMORY_MAX_LINES`, `MEMORY_MAX_BYTES`). A memory
  over the limit refused the run.
- The refusal said that a Holi memory file was too large and not which. A file that could not be
  opened at all (no permission) failed with the system's own message, which carries the path of
  the file on this machine.

A definition that does not parse already has a route: its Holi is listed with status `invalid`
and the parser's reason in `error`, the list and the Holi's page show the reason, and every call
that needs a valid Holi refuses that one by name.

## Options considered

For a soul that cannot be read:

- Leave it out of the list. The Holi would vanish with no reason given.
- List it as valid with an empty soul. The approval fingerprint covers the soul, so the Holi
  would read as changed and could be approved and run without its instructions.
- A status of its own. The renderer and the CLI would learn a second kind of "cannot be used"
  that they treat exactly as the first.
- The existing `invalid` route, with the file and the reason in `error`.

For an archive that is full:

- Raise or drop the limit for the archive. `search` reads the archive whole, so the file a run's
  command reads would grow without end.
- Append without reading. The same growth, and the write is no longer atomic.
- Drop the oldest archived lines to make room. Git keeps them, but nothing a run can reach does.
- Refuse and name the file. A run cannot shrink the archive with its commands, so every Holi with
  a long history would end up waiting for a person.
- Set the full archive aside under a dated name and start a new one.

For a `MEMORY.md` over the limit at the start of a run:

- Refuse the run and name the file. Memory is notes, not part of what was approved, and a
  `MEMORY.md` one line under the limit already starts a run on its first lines with a note that
  the rest did not load.
- List the Holi as invalid. The list would read every Holi's memory to say so, and approval would
  depend on a file it does not cover.
- Read the head of the file, which is all the prompt uses.

For what a refusal names:

- The absolute path. It is the path on this machine, and it crosses to the renderer and into a
  run's context.
- No file, as `readText` had it. `search` reads many files and `remember` two, so the person is
  not told which to fix.
- The vault-relative path.

## Decision

**The reader reports a fault and does not word the refusal.** `readText` throws `HoliFileFault`
with the file's absolute path and a reason: the file is larger than `FILE_MAX`, or it could not be
read. The fault's own message names no path. Each caller that knows the vault turns it into what
it answers.

**A Holi whose `SOUL.md` cannot be read is listed as invalid.** `readHolis` catches the fault and
gives that Holi's entry a failed parse whose error is `SOUL.md` and the reason, unless its
`holi.yaml` already failed to parse, whose reason then stands. Everything downstream is the
existing route: status `invalid`, the reason in `HoliSummary.error`, and `BAD_REQUEST` naming the
Holi file from the calls that need a valid Holi. Every other Holi lists and runs as before.

**A full archive becomes a dated topic note.** Before `remember` reads the archive, it adds the
archive's size on disk to the size of a new archive holding the lines it is about to move. When the
sum passes `FILE_MAX` it renames `memory/archive.md` to `memory/archive-<date>.md` (`-2`, `-3` and
so on when that name is taken) and the lines go into a new `archive.md`. The decision uses the size
alone, so an archive that is already over the limit, by hand or by a merge, is set aside the same
way without being read. The dated file is a topic note like any other: `search` reads it, the prompt
lists it, and `recall` prints it.

**A run starts on the head of its memory.** `systemFor` reads `MEMORY.md` with `readHead`: the
whole file up to `FILE_MAX`, and the first `FILE_MAX` bytes of a larger one. `loadedMemory` keeps
far less than that, so the prompt holds the same lines either way, and its note that more lines
did not load is given.

**A refusal names the file by its vault-relative path.** The memory commands, `holis.files` and
`holis.save` turn a fault into `BAD_REQUEST` with the path from the vault's root and the reason.
Each path segment is percent-encoded, as file names shown to a run are
([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)), so a file name cannot put a line break or
a tag into the message.

## Consequences

A Holi with a soul over the limit shows as it does when its `holi.yaml` is broken: under its id,
without its name and face, and it cannot be approved, sent work or run until the soul is
shortened. Its approval is kept and holds again once the soul reads as it did.

Topic notes named `archive-<date>` appear in a long-lived Holi's `memory/` folder and in the topic
list of its prompt, one for every 256 KB archived. Nothing merges or prunes them. A run may add to
one with `remember --topic`.

Two machines that set an archive aside on the same day each write `archive-<date>.md`, a file
both sides added, where before both changed `archive.md`.

Known limits:

- For a `MEMORY.md` over the limit, the count of lines that did not load covers the head that was
  read, not the whole file.
- `remember`, `revise`, `forget`, `recall`, `holis.files` and `holis.save` still refuse a
  `MEMORY.md` or a topic note over the limit, now naming it. A person shortens the file in the
  vault. A topic note grows with `remember --topic` and has no archive of its own.
- An archive set aside while already over the limit is a topic note over the limit: `search` and
  `recall` of it refuse and name it until a person splits it.
- When the lines moved in one `remember` are themselves near the limit, the new archive can pass
  it. The next `remember` that archives sets it aside.
- A `holi.yaml` that cannot be opened is still left out of the list, as before.
- A run whose `MEMORY.md` cannot be opened fails to start with a message that names no file.

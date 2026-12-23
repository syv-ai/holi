# 0068: A memory command says what it redacted

- Status: Proposed
- Date: 2026-12-23

## Context

Main redacts what looks like a credential from the lines a write adds to a Holi's memory
([ADR 0058](0058-one-secret-detector-and-memory-redaction-in-main.md)). The commands answered as
if nothing had happened: `holi holis remember` said `remembered` and `revise` said `revised` while
the file held `«redacted N chars»` in place of part of the fact. The detector is best effort and
has false positives, so a run could lose part of a fact that held no secret and learn of it only on
its next read of the memory, in a later run, when it no longer knows what it meant to write.

## Options considered

For a write the detector changes:

- Refuse it and write nothing. The file never holds a marker, and the run rephrases in one command.
  But a run that does not react loses the whole fact and not one value of it, a line that is
  redacted on its way to the archive is not the calling run's to rephrase, and the plugin already
  prefers a smaller result that says so over a refusal: a memory over the limit starts the run on
  its head with a note ([ADR 0060](0060-a-holi-file-fault-stays-with-its-holi.md)), and ADR 0058
  chose to redact over refusing.
- Save it and answer as before. The problem above.
- Save it and say so in the answer.

For what the answer carries:

- A sentence added to the text. The UI door and a test would have to read prose.
- A count. The run is not told which line, and a `remember` that also archives can redact a line
  the run never wrote.
- The lines as they were written, each with its file.

For what is printed of a redacted line:

- What the run gave. That puts a credential into the command's output a second time, and from
  there into the transcript.
- The line as written, marker included, fenced as every memory line a command prints is
  ([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)).

For the page's save (`holis.save`):

- The same field. The page builds its line with the shared rules, which redact with the same
  detector before the text is sent, so main's own redaction changes nothing of what the page sends
  and the field would be empty while the line on screen holds a marker.
- Leave the answer as it is. The page reloads the file after every save and shows the line with
  its marker in the list the person just edited.

## Decision

**A redacted write is saved, and the answer says so.** `remember`, `revise` and `forget` in
`apps/desktop/src/plugins/holis/main/memory.ts` answer a `MemoryWrite`: `said`, the text they
answered before, and `redacted`, a list of `{ file, line }`. `file` is the path inside the Holi's
folder, percent-encoded as shown file names are, and `line` is the line as written, in its
`memory` block. The list is empty when nothing was redacted.

Two comparisons fill it, both of what was given against what was written:

- The fact against the detector. `remember` and `revise` build their line with `memoryEntry`,
  which redacts before main's write sees it. When `redactSecrets` changes the fact, the built line
  is listed.
- The text against the file. `writeMemory`, the one function that writes a memory file, lists each
  line of the written text that the text it was given does not have.

A line found both ways is listed once.

**What each door answers:**

- `remember`: the new line when the fact was redacted, under `MEMORY.md`. A fact that is already
  remembered in its redacted form writes nothing and still lists that line.
- `remember --topic`: the same, under `memory/<topic>.md`.
- `revise`: the new line when the fact was redacted, and the struck line when striking it redacted
  a credential it still held in plain. A struck line that already held a marker is not listed.
- `forget`: nothing of its own. It lists a line only when its write changed one, which is the
  file's last line losing trailing space, as ADR 0058 describes.
- The archive move: each older line that was redacted on its way out of `MEMORY.md`, under
  `memory/archive.md`. That name stands for the archive: a move too large for one file also fills
  dated archives, and a line an archive already holds is not written again.
- `holis.save`: unchanged, `{ ok, hash }` with the hash of the text as written. The Memory tab of a
  Holi's page shows the saved line with its marker.

**The CLI prints it.** After `said` come one line for each entry, `redacted`, the file and the
fenced line, separated by tabs, and one sentence that says a part was replaced and that `revise`
rephrases it. With nothing redacted the output is `said` alone, as before.

This replaces the paragraph "What the caller is told is unchanged" of ADR 0058. The rest of that
record stands.

## Consequences

A run that gets a false positive can rephrase in the same turn. Rephrasing with `revise` leaves the
struck line, marker included, in the memory until it is archived.

The answer of the three commands is an object and no longer a string. Nothing but the CLI door
reads them.

The prompt's memory rules do not mention the `redacted` lines; the sentence the CLI prints is what
a run is told.

A person who types a credential on the page is not told in words: the list shows the marker.

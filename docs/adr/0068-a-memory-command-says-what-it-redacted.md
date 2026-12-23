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

- A sentence added to the text. A reader of `--json` and a test would have to read prose.
- A count. The run is not told which line, and a `remember` that also archives can redact a line
  the run never wrote.
- The lines as they were written, each with its file and whether it is the run's own.

For what is printed of a redacted line:

- What the run gave. That puts a credential into the command's output a second time, and from
  there into the transcript.
- The line as written, marker included, fenced as every memory line a command prints is
  ([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)).

For where a listed line is taken from:

- The line the command built from the fact. Main's write redacts the text again, as one text, and
  catches what the built line still held (a label on one line and its value on the next, once they
  are joined). The answer would then hold a value the file does not.
- The written text only.

For a fact whose redacted line is already in the file ("already remembered"):

- List the line the command built, with the next step. Nothing was written, the line may differ
  from the one the file holds (a date, an `until`), and a `revise` on it would strike another
  fact's line.
- List nothing. No write, so no redaction.

For the next step:

- One sentence after any list. A line in the archive, a struck line and an older line are not
  lines `revise` can rephrase, or not the calling run's fact.
- Mark each line as the one the run gave or an older one, and print the next step only when the
  run's own line is listed.

For a long list:

- Answer every line. The CLI door spills an answer over 16 KiB to a file, and the run then reads a
  notice in place of `remembered`.
- Stop at a size and count the rest.

For the page's save (`holis.save`):

- The same field. The page builds its line with the shared rules, which redact with the same
  detector before the text is sent, so in the ordinary case main's own redaction finds nothing
  left and the field would be empty while the line on screen holds a marker.
- Leave the answer as it is. The page reloads the file after every save and shows the line with
  its marker in the list the person just edited.

## Decision

**A redacted write is saved, and the answer says so.** `remember`, `revise` and `forget` in
`apps/desktop/src/plugins/holis/main/memory.ts` answer a `MemoryWrite`:

- `said`, the text they answered before.
- `redacted`, a list of `{ file, line, given }`. `file` is the path inside the Holi's folder,
  percent-encoded as shown file names are. `line` is a line of the file after the write, in its
  `memory` block, which trims it and defuses the three tags as for every line a command prints.
  `given` is true for the line that holds the fact this call gave. The list is empty when nothing
  was redacted.
- `more`, how many redacted lines are not in the list.

**Every listed line is read off the written text.** `remember` and `revise` build their line with
`memoryEntry` and pass it through the detector once more as one line (`builtEntry`), so the line
they add is already as main writes it, and they know whether the detector changed the fact.
`writeMemory`, which writes `MEMORY.md` and the topic notes, lists two kinds of line, both taken
from the text it wrote: the built line of a redacted fact when the written text holds it
(`given`), and each line of the written text that the text it was given does not have. A line is
listed once. The archive is written by `archiveMoved`; `remember` lists each moved line that
redaction changed, in the form the archive gets, ` · moved <date>` included.

**The list stops at 8 KiB** of fenced lines (`REDACTED_MAX_BYTES`), the fact's own line first, and
`more` counts the rest.

**What each door answers:**

- `remember`: the new line when the fact was redacted, under `MEMORY.md`, `given`.
- `remember --topic`: the same, under `memory/<topic>.md`.
- A fact that is already remembered, in its redacted form too: nothing is written and `redacted`
  is empty.
- `revise`: the new line when the fact was redacted, `given`, and the struck line when striking it
  redacted a credential it still held in plain. A struck line that already held a marker is not
  listed.
- `forget`: nothing of its own. It lists a line only when its write changed one, which is the
  file's last line losing trailing space, as ADR 0058 describes. `remember` and `revise` list that
  line too when they trim it.
- The archive move: each older line that was redacted on its way out of `MEMORY.md`, under
  `memory/archive.md`. That name stands for the archive: a move too large for one file also fills
  dated archives, and a line an archive already holds is not written again.
- `holis.save`: unchanged, `{ ok, hash }` with the hash of the text as written. The Memory tab of a
  Holi's page shows the saved line with its marker.

**The CLI prints it.** After `said` comes one line for each entry: `redacted`, then `given` or
`older`, the file and the fenced line, separated by tabs. A `more` above zero adds a line of
`redacted`, `more` and the count. When a `given` line is listed, a last line says that a part of
the fact was replaced and that `revise` says it another way. With nothing redacted the output is
`said` alone, as before. With `--json` the three commands print the object for every call, where
they printed a string.

This replaces the paragraph "What the caller is told is unchanged" of ADR 0058. The rest of that
record stands.

## Consequences

A run that gets a false positive can rephrase in the same turn. Rephrasing with `revise` leaves the
struck line, marker included, in the memory until it is archived.

The answer of the three commands is an object and no longer a string, in `--json` output as well.
They are on the CLI door only.

The same fact given twice is one line also when main's write would have redacted more of it than
`memoryEntry` did: the line is compared in the form it is written.

Two facts that differ only in a redacted value of one length are one line, and the second is
answered `already remembered` with nothing listed. That was so before and is not told.

The prompt's memory rules do not mention the `redacted` lines; the line the CLI prints is what a
run is told.

A person who types a credential on the page is not told in words: the list shows the marker.

# 0068: A memory command says what it redacted

- Status: Proposed
  Superseded in part by [ADR 0102](0102-redaction-preserves-memory-lines.md).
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
- The line the command built, passed through the detector once more so that it is already as
  written. Tried. The detector reads the text between markers piece by piece, so the marker of the
  extra pass changes what the write then sees: a key block from a `BEGIN` in the fact to an `END`
  on disk was no longer matched and was stored in plain, and a few facts lost text that was no
  secret. What is written must not depend on this change.
- The written text only, with the files written exactly as before this change.

For how the run's own line is known in the written text:

- By being equal to the built line. The write changes that line whenever it redacts it further or
  merges it with others, and the run's own line is then told as an older one.
- By its place: last for `remember`, after the struck line for `revise`.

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
- Stop at the first line that does not fit and count the rest. One long line moved to the archive
  would hide every shorter one after it.
- Keep to a size, leave out a line that does not fit and count it.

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
  `given` is true for the line of the written text that stands where this call put its fact. The
  list is empty when nothing was redacted.
- `more`, how many redacted lines are not in the list.
- `rephrase`, `null` or `{ topic }`: set when a `given` line that `revise` can find again is
  listed (a dated line that is not struck, as
  [ADR 0071](0071-a-holis-memory-keeps-its-budget-and-its-dates.md) has it), with the name of the
  topic note it is in, or `null` for `MEMORY.md`.

**What is written does not change.** The three commands write the same bytes as before this
record; only the answer is new.

**Every line `writeMemory` lists is read off the text it wrote.** `writeMemory` writes `MEMORY.md`
and the topic notes. It lists each line of the written text that the text it was given does not
have. `remember` and `revise` also tell it where their new line is (last, or after the struck
line) and whether the detector changed the fact as given. The line of the written text at that
place is listed as `given` when the detector changed the fact or that line is no longer the line
the command built. The place is found by counting lines: from the end when the lines after it are
unchanged, from the start when the lines before it are, so a line the write merged into a key
block with its neighbours is still found. When lines changed on both sides of it, or counting from
the start and end gives different lines, the place is not known. As a fallback, the built line is
used only when it was not already in the file and appears exactly once in the written text; an older
occurrence cannot be claimed as the run's own. Otherwise changed lines are listed without a `given`
one. A line is listed once.

**Every archive line listed is read off the text the archive got.** `archiveMoved` writes the
archive. It redacts each archive text once more as one text, with the lines the archive already
held as on disk, and hands back the lines it added, as written. `remember` lists those of them
that are not a moved line in plain with ` · moved <date>` after it. A key block that a moved line
closes in the archive is therefore listed as the one merged line the archive holds. Matching plain
moved lines are accounted for by occurrence, so one unredacted duplicate cannot hide another
occurrence that was redacted. Moved lines an archive already held are not written and not listed.

**The list keeps to 8 KiB** of fenced lines (`REDACTED_MAX_BYTES`). The fact's own line comes
first, then other lines of the same file, then the archive's. A line that does not fit is left out
and counted in `more`, and the lines after it are still tried.

**What each door answers:**

- `remember`: the new line when it holds something redacted, under `MEMORY.md`, `given` unless
  its place is not known as above.
- `remember --topic`: the same, under `memory/<topic>.md`, with the topic in `rephrase`. The
  suggested topic can be passed back through `topicName` to address the same note, including names
  whose file has a double `.md` suffix.
- A fact that is already remembered, in its redacted form too: nothing is written, `redacted` is
  empty and `rephrase` is `null`. ADR 0071 names the two cases in which a fact the memory holds
  is written again: the call gave another `until`, or the line does not load.
- `revise`: the new line when it holds something redacted, `given` on the same terms, and the
  struck line when striking it redacted a credential it still held in plain. A struck line that
  already held a marker is not listed. Since ADR 0071 a `revise` fits the budget, so it also
  lists lines as the archive move below does, the struck line among them when it was moved.
- `forget`: nothing of its own. It lists a line only when its write changed one, which is the
  file's last line losing trailing space, as ADR 0058 describes. `remember` and `revise` list that
  line too when they trim it.
- The archive move: each older line that was redacted on its way out of `MEMORY.md`, under
  `memory/archive.md`. That name stands for the archive: a move that does not fit in the room the
  archive has left also fills dated archives, and a line an archive already holds is not written
  again.
- `holis.save`: unchanged, `{ ok, hash }` with the hash of the text as written. The Memory tab of a
  Holi's page shows the saved line with its marker.

**`rephrase` is `null` for a `given` line with `~~` in it.** `revise` and `forget` pass over every
line that holds `~~`, so the next step would lead nowhere.
[ADR 0071](0071-a-holis-memory-keeps-its-budget-and-its-dates.md) replaces this paragraph: a
struck line is one that starts `- ~~`, and `rephrase` is set for a line `revise` can find again.

**The CLI prints it.** After `said` comes one line for each entry: `redacted`, then `given` or
`older`, the file and the fenced line, separated by tabs. A `more` above zero adds a line of
`redacted`, `more` and the count. When `rephrase` is set, a last line says that a part of the fact
was replaced and that `revise` says it another way, with `--topic` and the note's name for a topic
note. With nothing redacted the output is `said` alone, as before. With `--json` the three
commands print the object for every call, where they printed a string.

This replaces the paragraph "What the caller is told is unchanged" of ADR 0058. The rest of that
record stands.

## Consequences

A run that gets a false positive can rephrase in the same turn. Rephrasing with `revise` leaves the
struck line, marker included, in the memory until it is archived.

The answer of the three commands is an object and no longer a string, in `--json` output as well.
They are on the CLI door only.

A listed line is what the file holds. When the detector caught a credential in part, the part it
missed is in the file and so in the answer: the command's output now shows it, where before only
the file did. The same holds for a credential in plain on a line the write merged with the new
one.

Two facts that differ only in a redacted value of one length are one line, and the second is
answered `already remembered` with nothing listed. That was so before and is not told.

The same fact given twice is two lines when the write redacts more of it than `memoryEntry` did
(a label on one line and its value on the next). That was so before.

`rephrase` can be set for a line `revise` still refuses: when another line of the file holds the
same text, `revise` finds two and refuses.

A `given` line that the write merged into a key block holds what is left of older lines as well as
of the fact. A `revise` on it strikes all of that.

The prompt's memory rules do not mention the `redacted` lines; the line the CLI prints is what a
run is told.

A person who types a credential on the page is not told in words: the list shows the marker.

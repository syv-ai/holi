# 0071: A Holi's memory keeps its budget and its dates

- Status: Proposed
  Superseded in part by [ADR 0102](0102-redaction-preserves-memory-lines.md).
  Superseded for page counts and revision dates by [ADR 0095](0095-holi-identity-and-expiry.md).
- Date: 2026-12-23

## Context

A Holi's `MEMORY.md` is one fact a line. A run's commands write dated lines
(`- 2026-10-04 · fact`, with ` · until <date>` for one that expires), `revise` strikes a line with
`~~` and adds its replacement, and a person may write lines of their own, without a date. A run
starts on what `loadedMemory` keeps of the file: `MEMORY_MAX_LINES` lines and `MEMORY_MAX_BYTES`
bytes. `remember` holds the file to that budget by moving dated lines to the archive
([ADR 0060](0060-a-holi-file-fault-stays-with-its-holi.md)).

An audit found the budget and the dates did not hold:

- `revise` adds a line and did not fit the budget, so a full memory grew by one line with each.
- A memory over the budget loaded from the top. The lines that did not load were the newest.
- `remember` never moves a person's line. With more of those than load, a new fact was written
  last, answered `remembered`, and never reached a run.
- A line past its `until` date still loaded.
- `--until` took any ten characters shaped like a date: `2026-13-45`, or a day already gone.
- The same fact given again with another `--until` was answered `already remembered` and kept the
  old date.
- `revise`, `forget` and the budget read `~~` anywhere in a line as "struck". A fact that holds
  `~~` could not be revised or forgotten.
- `revise` and `forget` matched any line by its text: a person's undated line, or a heading, could
  be struck or deleted by a run.
- A rule's refusal (an empty fact, no line with that text) reached the run as the sentence used
  for a file that could not be read, since the commands could not tell the two apart.

## Options considered

For which lines load from a memory over the budget:

- The top, as before. What `remember` appends is what is lost.
- The order the budget moves lines in: struck, expired, oldest dated, and a person's lines never.
  Without a line to keep, the one dated fact under 250 lines of a person's is the first to go, which
  is the fault above.
- The bottom. The file is written in order, so the newest lines load, whoever wrote them.

For a fact a command wrote or confirmed that would not load, which loading from the bottom makes
possible for a line above more of a person's lines than load:

- Answer as if it loaded. The fault above, mirrored.
- Say in the answer that the line is above the lines that load. The run cannot move it.
- Put the line last.

For a memory that a person's lines alone hold over the budget:

- Move dated lines while the file is over, as before. It is never within the budget, so every
  write moves every dated fact but the one it wrote, facts that load from the bottom.
- Move the dated lines that do not load. A second measure beside the budget, and the file still
  is not within it.
- Move nothing, and say so in the answer.

For an expired line:

- Load it and let the run read the date. The run has to do the arithmetic on every start, and the
  date it needs is today's, which it is not told.
- Move it to the archive when a run starts. A read would write to the vault.
- Leave it in the file and out of what loads.

For a fact given again:

- `already remembered` whatever the `until`, as before. The run is told something that is not so
  when it gave another date.
- Always make the line as the call gave it. A call without `--until` then takes the date away
  from a fact that had one, and a run repeats facts it was shown without meaning that.
- Strike the old line and add the new, as `revise` does. Two lines for one fact whose text did not
  change.
- Replace the dated line only for an `until` the call gave, and leave a held fact as it stands
  otherwise.

For which lines `revise` and `forget` may change:

- Any line that is not struck. A person's own lines are theirs: the budget already leaves them
  alone, and the page keeps them undated when it edits them.
- Dated lines only.

For what "struck" is:

- A line with `~~` anywhere. Markdown in a fact makes it unreachable.
- A line that starts as `revise` writes one: `- ~~`.

For a rule's refusal:

- Pass every error's message to the run. A fault from the disk can carry a path on this machine,
  which is why the commands answer one fixed sentence.
- An error type for the rules, whose messages are fixed text of Holi's own.

For when the budget is fitted, before or after the write redacts:

- Before, as `remember` did. A key block that opens on the line a `revise` strikes and closes in
  its new fact is one text only while both lines are in the file. Once the struck line has moved
  out, neither half is redacted, in the memory or in the archive.
- After. The text is redacted whole, as it is for a memory under its budget, and what is moved
  and what is written are lines of that text.

## Decision

The rules are in `packages/shared/src/holi-memory.ts`; `apps/desktop/src/plugins/holis/main/memory.ts`
applies them.

**`revise` fits the budget as `remember` does.** Both write `MEMORY.md` through `writeFitted`.
`writeMemory` redacts the text as one, fits the redacted text with `fitMemoryBudget`, moves what
left it to the archive and writes the rest, with no second redaction of `MEMORY.md`.
`fitMemoryBudget` is told which line to keep by its place and answers where that line is
afterwards, so the line listed as the run's own
([ADR 0068](0068-a-memory-command-says-what-it-redacted.md)) is still read off the written text at
that place. The line a `revise` has just struck is moved like any struck line: first, oldest
first. A topic note has no budget and no archive, as before.

**A line moves only when moving can bring the memory within its budget.** `fitMemoryBudget`
first measures the lines it never moves: lines without a date and the line it keeps. When those
alone are over the budget it moves nothing and answers `over`. Otherwise it moves struck lines,
then expired ones, then the oldest, until the file is within the budget.

**An answer says when the memory is over its budget.** `overBudget` is true when `MEMORY.md` is
over its budget after the command, and the CLI prints one line for it. That includes
`already remembered` and `forget`, which measure the file and move nothing. It is false in the
answers for a topic note, which has no budget.

**A run loads the newest lines.** `loadedMemory` counts from the bottom and keeps whole lines
while they fit both limits. The count of lines that did not load is of the lines above them.

**The line a command wrote or confirmed is among the lines that load**, except when the write merges
the lines of a split key block (known limits). A memory within its budget loads every line that has
not expired. In one that is over, `fitMemoryBudget` puts the line it keeps last when it would not
load where it is, which is the new line of a `revise` above more of a person's lines than load.
`remember` of a fact whose dated line is in the file and does not load moves that line last, as it
stands, and says so.

**An expired line does not load.** A line whose `until` is before today is left out of what
`loadedMemory` keeps, and is not counted as a line that did not load. Today is the clock
`createHolis` is given, as the day of this machine. The line stays in the file, and `search` and
`recall` still show it. This holds for a person's line that ends in ` · until <date>` too. The
budget moves an expired dated line to the archive ahead of live ones. It never archives a person's
undated line, and moves one last only when it takes that line for the run's own (known limits).

**`until` is a day on the calendar, today or later.** `memoryEntry` refuses any other. It reads
the date off the line it built, so a fact whose own text ends in ` · until <date>` is held to the
same rule, in `remember` and in `revise`. A line edited on the Holi's page keeps the `until` it
had, expired or not. The example date in the refusal and in the prompt's memory rules is the day
after today, never a fixed one.

**A fact given again changes its line only for an `until` the call gave.** `addMemoryEntry`
compares the fact, and looks at the lines of it that are not struck:

- Without an `until` in the call, a line of the fact that loads holds it, whatever `until` that
  line has. Nothing is written and the answer is `already remembered`.
- With one, a line that loads and has that same `until` holds it. Otherwise every dated line of
  the fact that is not struck is removed and the new line is added last, with today's date. The
  `until` may be the flag or the end of the fact's own text; the answer names the one the line
  got.
- Without one, when no line of the fact loads: the last dated line of it that has not expired is
  moved last unchanged, and an expired line of it stays where it is. When every dated line of it
  is past its `until`, those are removed and the fact is written anew, last and without an `until`.
- This rule never removes or moves a person's undated line with the same fact. When it does not hold
  the fact as above, the new line is added beside it.

In a topic note nothing is loaded, so every line that is not struck counts as one that loads.

This changes one sentence of ADR 0068, "A fact that is already remembered, in its redacted form
too: nothing is written": that is so unless the call gave another `until` or the line does not
load.

**`revise` and `forget` change dated lines that are not struck.** `isMemoryFact` is that test. A
line without a date, a heading and a struck line are not matched. When only such a line holds the
text, the refusal says so.

**A struck line is one that starts `- ~~`.** The commands, the budget and the page's list read it
so. `rephrase` in a command's answer is set for a `given` line that `isMemoryFact` takes, which
is a line `revise` can find again. This replaces the paragraph "`rephrase` is `null` for a
`given` line with `~~` in it" of ADR 0068 and the words "without `~~` in it" in its list of
fields. A struck line that a `revise` moved to the archive is listed under `memory/archive.md`
when it was redacted on its way, not under `MEMORY.md`. The rest of that record stands.

**A rule's refusal is a `MemoryRuleError`.** Every refusal in `holi-memory.ts` throws one, and the
commands answer its message with `BAD_REQUEST`. Any other error that is not a `CapabilityError`
still becomes the one fixed sentence.

**A memory larger than Holi reads.** `systemFor` still reads the first 256 KB of the file
(ADR 0060). That part can end in the middle of a line, so the last part line is dropped before
`loadedMemory` keeps the newest lines of the rest. The prompt's note says that of the part Holi
reads only the newest lines are loaded, and nothing after that part.

## Consequences

For a vault in use, three things differ once a command writes. A `revise` on a full `MEMORY.md`
moves lines to the archive, most often the line it just struck, and every line over the budget
when the file already was over it by dated lines. An expired line no longer reaches a run. And
the `until` of a held fact is replaced by a `remember` that gives another one, in the flag or in
the fact, and by nothing else.

A `revise` can now be refused for the archive as `remember` can, with any kind of file fault the
archive can have. `revise` answers how many lines it moved and lists the ones it redacted on the
way, as `remember` does.

A memory over the budget loses its top to a run and no longer its bottom: a heading, a person's
oldest lines, and a run's own dated facts that stand above them. The prompt's count and the
page's "lines not loading" say how many, not which. A fact among them loads again once a command
writes or confirms it.

A memory that a person's lines hold over the budget is no longer emptied of its dated facts by
each write. It grows by every fact remembered until it reaches the file limit, and then
`remember` and `revise` refuse with kind `full`. Each answer for `MEMORY.md` says the memory is over
its budget. `forget` shortens it by a dated line; only a person can bring it within the budget.

An expired line that has not been archived takes a line of the file and none of the prompt. The
page counts lines of the file, so it can show a memory as fuller than what loads. A memory whose
every line is expired reads as empty in the prompt.

A fact that has expired is made to load again by remembering it: its expired dated line is
removed, not struck and not archived. Git has it.

`revise` and `forget` no longer match a line without a date, in `MEMORY.md` or a topic note. A
person changes one on the Holi's page or in the file. A run's write can still take one away: when it
redacts a key block split over lines, the lines between the halves go into the marker. A dated line
is a fact to the commands whoever typed it: `revise` and `forget` change it, the budget archives it,
and a `remember` with another `until` replaces it.

A fact that holds `~~` is shown with it on the Holi's page, where the page dropped every `~~`
before, and a line a person struck by hand shows without its closing `~~` as before.

Two machines in two time zones can disagree for a day about whether a line has expired. Nothing
is written by that.

Known limits:

- `revise` writes its new line without the `until` the struck line had. A new fact that ends in
  ` · until <date>` keeps that date.
- `--since` of `search` is not checked against the calendar. It is compared as text.
- A memory larger than Holi reads loads the newest lines of its first 256 KB. The newest part of
  the file, after that, is still lost to a run, as before.
- The page's bar and count compare the number of lines with `MEMORY_MAX_LINES` and know nothing of
  the byte limit or of expired lines.
- A dated line longer than the byte budget does not load wherever it stands, so moving it last
  does not make it load.
- When the write's redaction changed lines on both sides of the run's own line, its place is not
  known (ADR 0068). This takes a write that merges the lines of a split key block. The budget then
  keeps the line at the place the command gave, which can be another one: the run's own line may
  then stay above the lines that load, or go to the archive, and a person's undated line may be
  moved last.
- A key block split over several lines is redacted as one text, with every line between its halves,
  the run's new line among them. Key blocks split over lines are
  [issue #1489](https://github.com/syv-ai/holi/issues/1489).
- The budget is fitted after redaction. A credential already in plain on disk stays in its
  untouched line, where one moved to the archive would have been redacted.
- `isMemoryFact`, the pattern for a dated line and the pattern for a struck one each spell a part
  of the line's grammar. They are beside each other in `holi-memory.ts` and agree.

# 0071: A Holi's memory keeps its budget and its dates

- Status: Proposed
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

For an expired line:

- Load it and let the run read the date. The run has to do the arithmetic on every start, and the
  date it needs is today's, which it is not told.
- Move it to the archive when a run starts. A read would write to the vault.
- Leave it in the file and out of what loads.

For a fact given again with another `until`:

- `already remembered`, as before. The run is told something that is not so.
- Strike the old line and add the new, as `revise` does. Two lines for one fact whose text did not
  change.
- Replace the old dated line with the new one.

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

## Decision

The rules are in `packages/shared/src/holi-memory.ts`; `apps/desktop/src/plugins/holis/main/memory.ts`
applies them.

**`revise` fits the budget as `remember` does.** Both write `MEMORY.md` through one function,
`writeFitted`: it fits the text with `fitMemoryBudget`, moves what left it to the archive and
writes. `fitMemoryBudget` is told which line to keep by its place and answers where that line is
afterwards, so the line listed as the run's own
([ADR 0068](0068-a-memory-command-says-what-it-redacted.md)) is still read off the written text at
that place. The line a `revise` has just struck is moved like any struck line: first, oldest
first. A topic note has no budget and no archive, as before.

**A run loads the newest lines.** `loadedMemory` counts from the bottom and keeps whole lines
while they fit both limits. The count of lines that did not load is of the lines above them.

**An expired line does not load.** A line whose `until` is before today is left out of what
`loadedMemory` keeps, and is not counted as a line that did not load. Today is the clock `createHolis` is
given. The line stays in the file, `search` and `recall` still show it, and the budget still
moves it to the archive ahead of live lines. This holds for a person's line that ends in
` · until <date>` too.

**`until` is a day on the calendar, today or later.** `memoryEntry` refuses any other. It reads
the date off the line it built, so a fact whose own text ends in ` · until <date>` is held to the
same rule. A line edited on the Holi's page keeps the `until` it had, expired or not.

**A fact given again takes its new `until`.** `addMemoryEntry` compares the fact and the `until`.
When a line that is not struck holds both, nothing is written and the answer is
`already remembered`. Otherwise every dated line with that fact is removed and the new line is
added last: one line, with today's date. A person's undated line with the same fact is left where
it is and the new line is added beside it.

**`revise` and `forget` change dated lines that are not struck.** A line without a date, a heading
and a struck line are not matched. When only such a line holds the text, the refusal says so.

**A struck line is one that starts `- ~~`.** `isStruckMemoryLine` is the one test, used by the
commands, the budget, the page's list and the `rephrase` field of a command's answer. This
replaces the paragraph "`rephrase` is `null` for a `given` line with `~~` in it" of ADR 0068:
`rephrase` is `null` for a `given` line that is struck. The rest of that record stands.

**A rule's refusal is a `MemoryRuleError`.** Every refusal in `holi-memory.ts` throws one, and the
commands answer its message with `BAD_REQUEST`. Any other error that is not a `CapabilityError`
still becomes the one fixed sentence.

**A memory larger than Holi reads.** `systemFor` still reads the head of the file
(ADR 0060). The head can end in the middle of a line, so that last part line is dropped before
`loadedMemory` keeps the newest lines of the rest.

## Consequences

A `revise` on a full `MEMORY.md` moves a line to the archive, most often the line it just struck,
and can now be refused with kind `full` for the archive as `remember` can.

A memory over the budget loses its top to a run and no longer its bottom: a heading, and a
person's oldest lines when there are more of them than load. The prompt's count and the page's
"lines not loading" say how many, not which.

An expired line that has not been archived takes a line of the file and none of the prompt. The
page counts lines of the file, so it can show a memory as fuller than what loads.

`remember` with a fact it already holds and no `--until` removes the `until` of the line it
holds. That is how an expired fact is made to load again.

A run can no longer change a line a person wrote, in `MEMORY.md` or a topic note. A person does
that on the Holi's page or in the file.

A fact that holds `~~` is shown with it on the Holi's page, where the page dropped every `~~`
before, and a line a person struck by hand shows without its closing `~~` as before.

Known limits:

- `revise` writes its new line without an `until`, also when the line it strikes had one.
- `--since` of `search` is not checked against the calendar. It is compared as text.
- A memory larger than Holi reads loads the newest lines of its first 256 KB, which are neither
  its oldest nor its newest.
- The page's bar and count compare the number of lines with `MEMORY_MAX_LINES` and know nothing of
  the byte limit or of expired lines.

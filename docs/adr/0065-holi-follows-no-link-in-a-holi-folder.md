# 0065: Holi follows no link in a Holi folder

- Status: Proposed
- Date: 2026-12-23

## Context

A Holi's files are vault content: `.holi/holis/<id>/holi.yaml`, `SOUL.md`, `MEMORY.md` and the
notes in `memory/`, or a single `.holi/holis/<id>.yaml` with its memory in the folder beside it.
Git carries symbolic links, so a pull can put a link at any of those names. Main reads and writes
these files for a run that is held to its own memory
([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)), and for the Holi's page.

The readers opened a file with `O_NOFOLLOW`
([ADR 0060](0060-a-holi-file-fault-stays-with-its-holi.md)). That flag refuses a link in the last
segment of the path only. With a link in an earlier segment:

- `memory` a link to a folder outside the vault: `remember --topic`, `revise --topic` and
  `forget --topic` wrote there, the archive move of `remember` wrote `archive.md` and its dated
  copies there, `recall` and `search` read there, and the prompt of a run and the Holi's page
  listed the notes found there.
- `.holi/holis/<id>` a link beside a single-file Holi `<id>.yaml`: the same for `MEMORY.md`, by
  the commands, the page's save and the prompt.
- `.holi/holis` or `.holi` a link: every Holi was listed, approved and run from the folder it
  led to, and create, update and remove acted there.

In the last segment, a link and a folder read as empty. For `SOUL.md` that listed the Holi as
changed with an empty soul, which a person could approve and run without its instructions. A
`holi.yaml` that was a link, and a Holi folder that was one, left the list without a reason.

The paths were built in two modules: `memory.ts` for the soul, the memory and the notes, and
`holis.ts` for the definition and for creating, updating and removing a Holi.

## Options considered

For which paths a Holi file may be reached by:

- Any path whose target is inside the vault (`resolveRelative`). A link from one Holi's `memory`
  to another's, or to any folder of the vault, would be followed, and a run would read and write
  notes that are not its own.
- Only a path with no link in it (`exactPath`). Both are in `@holi/shared/path-safety-node`, and
  the second is what the agent's jobs and the Google plugin already use for files they write.

For where the check sits:

- In each command. Seven commands, the prompt and the four calls that list, create, update and
  remove a Holi reach these files, and the next one would have to remember it.
- In `memory.ts`, with `holis.ts` calling it for the listing only. The definition and the
  folder's life cycle would keep paths of their own.
- In one module that owns every file call of the plugin, so that neither `memory.ts` nor
  `holis.ts` imports `node:fs`.

For a name that `exactPath` refuses because the disk spells it differently (`Memory.md` for
`MEMORY.md` on a disk that ignores case):

- The same refusal as a link. It says a link is there when none is.
- Read it, as the disk does. The check would have to compare names without their case, which is
  a second rule beside `exactPath`, and a link could sit behind either spelling.
- Keep the refusal, give it a kind of its own and name the spelling on disk.

For a topic a run names in another case than its note has:

- Refuse it like any other spelling. `recall Prices` read `prices.md` on a disk that ignores
  case, and a run does not always repeat a name as it was written.
- Take the note of the listing whose name matches without case, when exactly one does, and check
  that exact path.

For a note whose file name is no vault path (a backslash in it):

- Refuse the listing. One such file would stop every `search` of that Holi.
- Leave it out of the listing, as a folder or a link in `memory/` is.

For a refused path:

- Empty, as a link in the last segment was. A soul would read as empty and a write would still
  need a refusal of its own.
- A refusal of its own class. The memory commands, the page and a run already pass a
  `HoliFileFault` on as it is.
- More kinds of `HoliFileFault`.

For a link in `.holi/holis` when a person removes its row:

- Refuse, as every other call on it does. The row stays until someone deletes the link by hand,
  and the app offers no way to.
- Remove the link itself and leave what it points to.

For how a test puts a link in place while a call runs:

- Replace `node:fs/promises` for the test. The test then names the Node function the module
  calls, and breaks when the module lists with another call or core's atomic write skips a step.
- Hand the module its calls to the disk as one object, with the real one as the default.

For a definition or a Holi folder that is a link:

- Leave it out of the list, as before. The Holi vanishes without a reason.
- List it as invalid with the fault, as a soul that cannot be read is.

For a memory folder that is a link, at the start of a run:

- Start the run without the list of topic notes. The run would meet the refusal at its first
  `recall`, and a person would not learn of it.
- Refuse the run and name the folder, as a `MEMORY.md` that cannot be opened does.

For a Holis folder that is a link:

- List no Holi. Every Holi would vanish without a reason.
- Refuse the list and every call that starts from it.

For a dated archive name that is a link when an archive is set aside:

- Refuse. The refusal would come after `archive.md` was already rewritten, against ADR 0060's
  rule that `remember` decides its refusals before its first write.
- Take it for a name that is taken, as a file with other content is, and use the next one.

For a file that changes between the check and the call:

- Check once. A folder swapped for a link after the check is followed.
- Compare the opened file's inode with the path's afterwards. Every memory write replaces its
  file by a rename, so a `recall` during a `remember` would be refused for no reason.
- Check the path again after an open and a listing, and immediately before each call that
  creates, writes or removes.

For `SOUL.md` when it is a folder:

- Leave it reading as empty. Refusing the link alone would leave the same Holi approvable
  without instructions by the other route.
- Refuse what exists and is not a regular file, with the kind `unreadable`.

## Decision

**One module owns the plugin's file calls.** `holis/main/files.ts` holds every call to the file
system that the Holis plugin makes for a Holi's files: `readHead`, `readFound` and `readText`,
`listEntries`, `entryKind`, `digestOf`, `writeText`, `createText`, `copyExclusive`, `makeFolder`
and `removeTree`. Each takes the vault root and a vault-relative path. `memory.ts` and `holis.ts`
import nothing from `node:fs`.

**The module's calls to the disk are one object.** `HoliDisk` names what `files.ts` asks of the
disk (`exact`, `resolve`, `look`, `list`, `identity`, `open`, `bytes`, `replace`, `create`, `copy`,
`makeFolder`, `remove`) and `nodeDisk` answers with `exactPath`, `node:fs` and `writeAtomic`.
`holiFiles(disk)` builds the functions above on it, `holiMemory(files)` the memory commands and
`createHolis({ files })` the rest, each with the real disk when given none. A test wraps
`nodeDisk` and acts before or after one of those steps.

**A Holi file is reached only by a path with no link in it.** `holiPath` in that module asks
`exactPath` and throws a `HoliFileFault` when it answers nothing. Every function above takes its
absolute path from `holiPath`. Four of them, `entryKind`, `createText`, `copyExclusive` for its
target and `removeTree`, take the folder from `holiPath` and add the last name themselves,
because they are asked about a name that may be anything: `lstat`, the two exclusive creates and
`rm` do not follow a link at their own name. A link whose target is inside the vault is refused
like any other.

**The path is checked again where it is used.** `readHead` checks it after the open and before it
reads, and `listEntries` after it listed. `writeText` hands the folder and the name of the path it
got to `writeAtomic` with the check as its `assertCurrent`, which runs before the folder is made,
before the temporary file is written and before the rename. `makeFolder` checks before and after
it makes the folder, and `removeTree`, `createText` and `copyExclusive` check immediately before
their call. An open that fails with `ELOOP` is the refusal of a link.

**Two more kinds, `linked` and `spelled`.** When `exactPath` answers nothing, `holiPath` walks the
path once to say why. A segment the disk spells otherwise, anywhere before the walk stops, is
`spelled`. Otherwise a segment that is a link, or a path the walk cannot explain, is `linked`, so a
path with a respelled segment ahead of a link is `spelled` first. For `spelled` the fault carries
the path in `onDisk` with every segment the walk reached as the disk has it, its message ends in
that path and its next step says to have it renamed. The walk stops at a link and at a name that is
not there, and the segments after that stay as they were asked. A path that is no vault path is
`unreadable`. The walk decides the wording only; whether a path is used is `exactPath`'s answer
alone.

**A next step is one the caller can take.** `full` answers by where the file sits in the Holi's
folder: another topic note for a note in `memory/`, whatever its name, a topic note for the
Holi's own `MEMORY.md`, and less text for a definition, a soul or the archive.
`spelled` says to have the name changed in the vault, since no command takes another spelling of
a file Holi names itself.

**A topic is matched to its note without case.** The four commands that take `--topic` or a topic
list the notes first. A note of exactly that name is used. Otherwise, when exactly one note has
the name in another case, that note is used, under its name on disk, and its path is checked like
any other. With none or several, the name is used as given. Only a note whose name `topicName`
accepts is matched, so a name that lowercases into a topic's letters without being made of them
(the Kelvin sign for `k`) is not, and the commands still name only the notes
[ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md) lets them.

**The listings hold what can be read.** `listEntries` leaves out an entry whose name is no vault
path. `memoryTopics` keeps regular files only, so a note that is a link or a folder is not named
in the prompt or on the page and `search` does not read it. `recall` of such a name refuses.

**What exists and is not a regular file is `unreadable`.** `readHead` refuses a folder or a named
pipe at the path, where it read them as empty. A missing file still reads as empty.

**A Holi whose definition, folder or soul cannot be read is listed as invalid.** `readHolis`
reads `holi.yaml` and a one-file Holi's `.yaml` through `readFound`, and the soul of every folder
Holi whose definition parses without asking first whether the file is there. A fault from either
takes the route ADR 0060 gave a soul that is too large: status `invalid`, the fault's message in
`error`, and the fault itself from every call that needs a valid Holi. A link in `.holi/holis`
whose name does not end in `.yaml` is taken for a Holi folder and listed the same way, with the
fault of its `holi.yaml`, unless an entry read before it already has its id. Entries that are not
links are read first, so the folder beside a one-file Holi holds that Holi's memory and is not a
Holi of its own. The links follow in the order of the listing, so of two links with one id
(`twin` and `twin.yaml`) the first listed is shown. A link's row carries `link` in its summary.

**Remove takes away the entry that was listed, and a link as a link.** Each row remembers the
entry of `.holi/holis` it was read from, and `remove` hands that entry to `removeTree`, never a
folder worked out from the id: a link named `holi.yaml` in `.holi/holis` has the id `holis`, and
a folder of that name is not its own. `removeTree` checks the folder that holds the name and
removes the name itself: a folder with all in it, a file, or a link, whose target it does not
touch. The row a memory folder that is a link leaves behind when its one-file Holi is removed is
such a link. The Holi's settings say for a link's row that only the link leaves the vault, and
the call carries what the person was shown: `remove` takes `link`, lists again and refuses with
`BAD_REQUEST` when the entry is now the other kind, so a folder that took a link's place is not
removed under that sentence. A call that says nothing is taken for a real Holi.

**A Holis folder that is a link refuses the list.** `readHolis` throws the fault for
`.holi/holis`, and list, approve, send, run, context, create, update, remove and every memory
command start from it.

**A memory that leads out refuses the run.** `systemFor` passes the fault of `MEMORY.md` or of
`memory` on, so a send and an automation's run do not start.

**A dated archive name that is anything but free is taken.** `setArchiveAside` asks `entryKind`
for each name in turn. A verified regular file with the same bytes as `archive.md` and a different filesystem
identity is its independent copy and ends the search. `digestOf` compares the directory entry
with the opened file and hashes that handle, not a second path-based stream. Any other entry,
a link or hard-link alias included, moves it to the next suffix, and a free name gets the
exclusive copy. `addArchiveAside` creates exclusively and moves on when the name exists. No
link at a dated name refuses a `remember`, so the paths that can refuse (`MEMORY.md`,
`archive.md` and `memory`) are all read before the first write.

**Update writes through the one `writeText`.** A definition is replaced by a rename and held to
`FILE_MAX`. `createText` holds the same limit, and `create` measures its three files before it
makes the folder, so a soul over the limit makes no Holi. `update` reads the definition with
`readFound` and answers that there is no such Holi when the file is gone since the listing.

## Consequences

A vault that used a link on purpose, to share notes between Holis or to keep them elsewhere,
loses that: the commands, the page and a run refuse until a real file or folder is there.

A Holi with a link at `SOUL.md`, at `holi.yaml` or at its folder shows as one with a broken
`holi.yaml` does, with the path and the reason. A link in `.holi/holis` that was never a Holi
shows the same way, until a person removes it. A Holi with a link at `MEMORY.md` or `memory` stays listed as approved, its
sends and runs refuse and name the path, and its Soul and Memory tabs show that the files could
not be read, since `holis.files` reads all three together.

With `.holi/holis` a link, main's refusal names the folder, but the Holis screen shows only that
the Holis could not be read, with Retry: the renderer drops the refusal's text
([issue 1475](https://github.com/syv-ai/holi/issues/1475)).

A topic is matched without case on every disk. Where the disk tells case apart,
`remember --topic Prices` used to start a second note beside `prices.md` and now adds to
`prices.md`.

A definition over `FILE_MAX`, or one that is a folder or a named pipe, is listed as invalid where
it was read whole or left out. Creating and removing a Holi refuse with a `HoliFileFault` of kind
`unwritable` where the system's own error came through.

On a platform without `O_NOFOLLOW`, which is expected on Windows, the open follows a link in the
last segment. The path check comes before the open and is meant to refuse it there too. That was
not tried on such a platform.

A note Holi did not name can match differently than before. macOS folds more letters than
`toLowerCase` does: with a hand-made `straße.md`, `recall strasse` and `remember --topic strasse`
read and wrote that note through the disk, and are now refused as `spelled`.

Still refused though nothing is a link, each with the kind `spelled` and the spelling on disk:

- `SOUL.md`, `MEMORY.md` or `holi.yaml` kept under another case (`soul.md`, `Memory.md`), and a
  `memory` folder kept as `Memory`. Holi writes these names itself and a vault that carries
  another spelling was edited by hand. On a disk that tells case apart the same vault has no
  such file at all, so reading it here would make one vault behave as two.
- `.holi/Holis`. The whole list refuses.
- `memory/Archive.md`. `remember` refuses when it has to archive, and every `search` of that Holi
  refuses, since `search` reads `archive.md` by that name.

Known limits:

- Node cannot open a file relative to an open folder, so every check is on the path and a link
  that comes and goes between two checks is not seen. Who can do that: a run, which is confined
  to the vault but may make links there when its allow list lets it run a shell, and a pull that
  lands in the middle of a call. A run that loops `recall` while it swaps `memory` for a link and
  back reads the outside note now and then: a review of this change measured 1.2% of the reads,
  with a slow swap.
- For a write the same swaps cost more the more there are. A link that appears between the check
  and `mkdir` leaves the missing folders, empty, where it leads. One that appears before the
  temporary file is written and is gone before the rename leaves that temporary file, with the
  note's text, where it led. One that is there for the temporary file and for the rename, and
  gone at each check, writes the note there. Measured in review: with three timed swaps `update`
  wrote the definition where the link led and still answered `linked`.
- `removeTree`, `createText` and `copyExclusive` check immediately before their call and not
  after. A link that appears between that check and the call is followed: a remove deletes where
  it leads. `copyExclusive` reads its source by its path, so a source swapped for
  a link after the check is read. `digestOf` hashes an opened regular file after comparing its
  identity with the directory entry, but a transient ancestor link between path checks can still
  redirect that open. Measured in review: with `memory` a link around the copy and
  a folder again after it, `remember` succeeds, the vault's full `archive.md` is replaced and its
  dated copy exists only where the link led.
- `remove` compares what the person was shown with its own listing, not with the disk at the
  moment of `rm`. A link swapped for a real folder between that listing and the call is removed
  as the folder it now is. A link's row reaches `rm` like any other, so the window above, a link
  at `.holi/holis` that appears before the call, is open for it too.
- A `create` that fails after its folder was made leaves what it made: an empty folder when the
  first file cannot be written, which then refuses the next `create` of that name, or a
  definition without a soul when a later file fails or was put there by someone else. Only the
  sizes are known before the folder is made.
- `entryKind` answers for the name it is asked about without checking it, and `readHolis` reads
  each definition and soul after the listing, each with its own check.
- A hard link to a file elsewhere is a regular file. A read returns that file's text. A write
  does not reach it: `writeText` replaces the entry by a rename and the other name keeps the old
  text.
- A topic that matches two notes without case and neither exactly is used as given: on a disk
  that tells case apart it starts a third note.

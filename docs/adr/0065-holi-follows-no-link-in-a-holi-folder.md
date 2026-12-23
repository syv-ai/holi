# 0065: Holi follows no link in a Holi folder

- Status: Proposed
- Date: 2026-12-23

## Context

A Holi's files are vault content: `.holi/holis/<id>/holi.yaml`, `SOUL.md`, `MEMORY.md` and the
notes in `memory/`. Git carries symbolic links, so a pull can put a link at any of those names.
Main reads and writes these files for a run that is held to its own memory
([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)), and for the Holi's page.

The readers in `holis/main/memory.ts` open a file with `O_NOFOLLOW`
([ADR 0060](0060-a-holi-file-fault-stays-with-its-holi.md)). That flag refuses a link in the last
segment of the path only. With a link in an earlier segment:

- `memory` a link to a folder outside the vault: `remember --topic`, `revise --topic` and
  `forget --topic` wrote there, the archive move of `remember` wrote `archive.md` and its dated
  copies there, `recall` and `search` read there, and the prompt of a run and the Holi's page
  listed the notes found there.
- `.holi/holis/<id>` a link beside a single-file Holi `<id>.yaml`: the same for `MEMORY.md`, by
  the commands, the page's save and the prompt.
- `.holi/holis` or `.holi` a link: every Holi was listed, approved and run from the folder it
  led to, and create wrote there.

A folder Holi's own folder was not affected: `readHolis` asks `lstat` what each name is and
takes a link for a single file, which a folder name is not.

In the last segment, a link and a folder read as empty. For `SOUL.md` that listed the Holi as
changed with an empty soul, which a person could approve and run without its instructions.

## Options considered

For which paths a Holi file may be reached by:

- Any path whose target is inside the vault (`resolveRelative`). A link from one Holi's `memory`
  to another's, or to any folder of the vault, would be followed, and a run would read and write
  notes that are not its own.
- Only a path with no link in it (`exactPath`). Both are in `@holi/shared/path-safety-node`, and
  the second is what the agent's jobs and the Google plugin already use for files they write.

For where the check sits:

- In each command. Seven commands and the prompt reach these files, and the next one would have
  to remember it.
- In the places that touch the disk: the reader, the one `write`, the topic listing, the archive
  copies and the listing of Holis.

For what a refused path is:

- Empty, as a link in the last segment was. A soul would read as empty and a write would still
  need a refusal of its own.
- A refusal of its own class. The memory commands, the page and a run already pass a
  `HoliFileFault` on as it is.
- One more `kind` of `HoliFileFault`.

For a memory folder that is a link, at the start of a run:

- Start the run without the list of topic notes. The run would then meet the refusal at its
  first `recall`, and a person would not learn of it.
- Refuse the run and name the folder, as a `MEMORY.md` that cannot be opened does.

For a Holis folder that is a link:

- List no Holi. Every Holi would vanish without a reason.
- Refuse the list and every call that starts from it, and name the folder.

For a file that changes between the check and the open:

- Check once. A folder swapped for a link after the check is followed.
- Compare the opened file's inode with the path's afterwards. Every memory write replaces its
  file by a rename, so a `recall` during a `remember` would be refused for no reason.
- Check the path again after the open and before each step of a write, as the Google plugin's
  task writes do through `writeAtomic`'s `assertCurrent`.

For `SOUL.md` when it is a folder:

- Leave it reading as empty. Refusing the link alone would leave the same Holi approvable
  without instructions by the other route.
- Refuse what exists and is not a regular file, with the kind `unreadable`.

## Decision

**A Holi file is reached only by a path with no link in it.** `holiPath(root, path)` in
`holis/main/memory.ts` asks `exactPath` and throws a `HoliFileFault` of kind `linked` when it
answers nothing. `readHead` (and so `readText`), `write`, `memoryTopics`, the two exclusive
creates of a dated archive and `readHolis` take their absolute path from it and from nowhere
else. The fault carries the vault-relative path that was asked for, not the segment that is the
link. A link whose target is inside the vault is refused like any other.

**The path is checked again where it is used.** `readHead` checks it after the open and before
it reads, `memoryTopics` after it listed, and `write` hands the check to `writeAtomic`, which
runs it before it makes the folder, before it writes the temporary file and before the rename.
An open that fails with `ELOOP` is the same refusal.

**What exists and is not a regular file is `unreadable`.** `readHead` refuses a folder or a named
pipe at the path where it read them as empty. A missing file still reads as empty.

**The topic list holds regular files only.** `memoryTopics` leaves out a note that is a link or
a folder, so the prompt and the page do not name it and `search` does not read it. `recall` of
such a name refuses.

**A Holi whose `SOUL.md` is a link or a folder is listed as invalid.** `readHolis` reads the soul
of every folder Holi whose `holi.yaml` parses, without asking first whether the file is there,
and a fault takes the route ADR 0060 gave a soul that is too large.

**A Holis folder that is a link refuses the list.** `readHolis` throws the fault for
`.holi/holis`, and list, approve, send, run, context, create, update, remove and every memory
command start from it.

**A memory that leads out refuses the run.** `systemFor` passes the fault of `MEMORY.md` or of
`memory` on, so a send and an automation's run do not start.

## Consequences

A vault that used a link on purpose, to share notes between Holis or to keep them elsewhere,
loses that: the commands, the page and a run refuse until a real file or folder is there.

A Holi with a link at `SOUL.md` shows as one with a broken `holi.yaml` does, with the path and
the reason. A Holi with a link at `MEMORY.md` or `memory` stays listed as approved, its sends
and runs refuse and name the path, and its Soul and Memory tabs show that the files could not be
read, since `holis.files` reads all three together.

On a platform without `O_NOFOLLOW` a link is now refused by the path check.

Known limits:

- Node cannot open a file relative to an open folder, so the checks are on the path. A folder
  swapped for a link after a check and swapped back before the next is followed once. For a
  write, a link that appears between the check and `mkdir` gets the missing folders made where
  it leads before the next check refuses.
- The exclusive creates of a dated archive are checked before the create and not after. The
  create itself refuses a link at its own name.
- `exactPath` compares names as the disk spells them. On a disk that ignores case, `recall Prices`
  of a note kept as `prices.md`, or a soul kept as `soul.md`, is refused with the kind `linked`
  though nothing is a link, where it was read before. The refusal's sentence names both causes,
  and its next step says to use the name as the topic list spells it.
- A hard link to a file outside the Holi's folder is a regular file and is read and written.
- A `holi.yaml` that is a link is left out of the list without a reason, as before.
- `update` and `remove` act on the path `readHolis` just listed and do not check it again.

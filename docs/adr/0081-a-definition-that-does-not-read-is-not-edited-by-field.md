# 0081: A definition that does not read is not edited by field

- Status: Proposed
- Date: 2026-12-24

## Context

An automation is a file in `.holi/schedules`, and a Holi is a `holi.yaml` with its `SOUL.md`. People
and agents write them by hand, and Holi's editors change them field by field. The parsers answer a
whole definition or one reason, and a stricter check, such as the one for allow rules
([ADR 0051](0051-one-shared-check-for-allow-rules.md)), can turn a file that read into one that does
not.

Such a file was listed as `invalid` with its reason, and its editor showed the fields the list left
out as empty. Saving an automation wrote that draft over the file. Changing one permission of a Holi
wrote a list with only that one. A schedule file is local and not in git, so its text was gone.

## Options considered

- Show the fields that can be read. The parsers stop at the first fault. Reading on would need a
  parser that recovers, and a second set of rules for what a half-read definition means.
- Let a save replace the file after a warning that names what is lost. Holi cannot name what it
  could not read.
- Keep a copy beside the file and write the new one. Both would be listed, or the copy would be a
  file nobody looks for.
- Hide the fields in the app only. A list read before the file broke would still save over it.
- Refuse the write in main, and show the reason and the way to the file in place of the fields.

## Decision

Main refuses. `schedules.save` and `holis.update` parse the text they are about to change, and refuse
with `BAD_REQUEST` when it does not parse. A Holi whose definition or soul has a file fault
([ADR 0060](0060-a-holi-file-fault-stays-with-its-holi.md)) refuses with that fault. A change that
would leave a YAML alias without its value is refused too. The file is not written in any of these.

A schedule file that is empty or holds only blank space has nothing to lose: it keeps its editor, and a
save fills it. One with settings and no prompt is refused, because the settings are the person's. A
byte order mark at the start of a schedule is read past, and a save leaves it out.

The list names the file in `unread`: the schedule, the `holi.yaml`, or the `SOUL.md` when that is the
one at fault. It is set only when the list holds nothing of the definition, so a schedule that reads
and cannot run keeps its editor, which is where a person picks another Holi for it. `unread.fix` says
what to put right: `text` for what the file says or how long it is, `file` for its name, a link on the
way to it, or a file Holi cannot open.

The app shows one notice for both (`composites/faulty-file-notice.tsx`) with the reason and the path.
For `text` it has a button that opens the file as text; for `file` it says to rename or replace the
file. Deleting stays.

What a person has typed and not saved stays on screen when the list is read again, whether the file
changed or stopped reading (`hooks/use-kept-edit.ts`). A field nobody typed in follows the file. While
the file does not read, saving is refused with the reason.

Both plugins compare the files of their folder between two scans and tell the app to read the list
again when one differs, so a corrected file gets its editor back. A Holi in one `.local.yaml` file is
outside the vault's watcher, so a change to it is found by the scan every 30 seconds. What a linked
Holi points to is not scanned: a change there shows when the list is next read for another reason.

## Consequences

An automation or a Holi with a mistake in its file cannot be repaired in its editor. The person
corrects the text or deletes it.

The check and the write are two steps. A file another program saves between them is still replaced.

A save over a file that reads but changed since the editor opened is not refused by this decision.
That includes edits kept while the file did not read: saving them after the file was corrected writes
over that part of the correction.

A schedule file Holi has no permission to open is still left out of the list, as before.

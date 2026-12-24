# 0077: A settings file that cannot be read refuses the write

- Status: Proposed
- Date: 2026-12-24

## Context

The files in `.holi/settings/` (`app.yaml`, `plugins.yaml` and their `.local` twins, `icons.yaml`,
`theme.css` and `theme.local.css`) are written by people, by the agent and by Holi. Holi reads a
file, merges its change and writes the whole document back. A file it could not open or parse was
read as empty, so the next write replaced it with that one change. The `.local` files are not in
git, so what they held was gone.

Readers are lenient on purpose: a broken settings file must not stop a vault from opening.

## Options considered

- Set the file aside and start a new one, as Holi does for its approvals
  ([ADR 0053](0053-unreadable-machine-files-are-set-aside.md)). Nobody edits those files, so a
  damaged one is damage. A settings file is open in someone's editor, and invalid for the seconds
  between two keystrokes. Moving it takes the file away while they type, and their next save and
  Holi's new file then compete for one name. For a shared file the move would also be committed as
  a deletion.
- Patch the broken text and keep the rest. It needs a parser that recovers, and guesses at what a
  half-typed line meant.
- Refuse the write and leave the file alone.
- Where the rule lives: a guard in each writer, or one function they all call.

## Decision

Refuse. `updateSettingsFile` (`apps/desktop/src/main/vault/settings-file.ts`) is the one way Holi
changes a file in `.holi/settings/` in place, and its type takes only those files. The one
exception is the reminder marks in `app.local.yaml`
(`apps/desktop/src/plugins/tasks/main/reminders/delivered-log.ts`). They are written synchronously,
so they carry their own copy of the check, and one test runs both over the same faults.

- No file, an empty file or only comments: written.
- The file cannot be opened, for any reason but its absence: refused, reason `unreadable`.
- The file opens and does not parse: refused, reason `unparseable`. For YAML that is text that is
  not one valid mapping, which includes a duplicate key and git's conflict markers. For a theme it
  is a conflict marker, or text left over outside complete `selector { }` blocks and comments.

The refusal is a `CapabilityError` (`UNAVAILABLE`) whose message names the file and says what to
do. A setting changed in the app shows it in a toast. A vault's reminders wait until its file is
corrected, and only the log says so.

Just before the rename the file is read once more. If it changed since the merge, Holi merges
again into the new text, so a save or a reminder mark made during a write is kept, and a mistake
saved then refuses.

## Consequences

Settings cannot be changed in Holi while their file is broken, and the person has to correct it by
hand or delete it. Reading is unchanged: until then a file that does not parse counts as empty.

A write to several files is not one transaction. When one of them is refused, the others may have
been written. The refusal is reported once every file has been tried.

A save that lands between the last read and the rename that follows it at once is still
replaced.

A theme is read leniently, so a half-typed declaration inside a complete block is not a fault and
is dropped at the next write, as before.

Seeding creates files that are missing and does not use this function. A file it has no permission
to read counts as present. An editor in Holi and the agent write the text they are given and are
not refused.

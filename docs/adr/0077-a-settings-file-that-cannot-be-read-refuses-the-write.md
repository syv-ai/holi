# 0077: A settings file that cannot be read refuses the write

- Status: Proposed
- Date: 2026-12-24

## Context

The files in `.holi/settings/` (`app.yaml`, `plugins.yaml` and their `.local` twins, `icons.yaml`,
`theme.css` and `theme.local.css`) are written by people, by the agent and by Holi. Holi reads a
file, merges its change and writes the whole document back. A file it could not open or parse was
read as empty, so the next write replaced it with that one change. The `.local` files are not in
git, so what they held was gone.

Replacing was deliberate when writing was first built: a corrupt file was not to be "allowed to
refuse the write forever", and a preference that did not stick was not to strand anyone while they
set up a vault.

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

- No file, an empty file, only comments, or only a `---` marker: written, whatever the line endings
  and with or without a byte order mark. A reminder mark agrees on all but the last: it refuses a
  file whose only YAML is `---`.
- The file cannot be opened, for any reason but its absence or a link: refused, reason `unreadable`.
- The file is a link, or a folder above it is: refused, reason `linked`. Settings are changed only in
  files that are in the vault themselves. This is stricter than seeding
  ([ADR 0080](0080-seeding-stays-inside-the-vault.md)), which follows a link to an ordinary place in
  the vault: a write replaces the entry, so a linked file would become a separate copy.
- The file opens and does not parse: refused, reason `unparseable`. For YAML that is text that is
  not one valid mapping, which includes a duplicate key and git's conflict markers. For a theme it
  is a conflict marker, a block whose selector Holi does not read, or a token outside a complete
  block, because the write would drop them. Other stray text, such as a `;` or a `}` after the last
  block, costs no block and is not a fault.

The refusal is a `CapabilityError` (`UNAVAILABLE`) whose message names the file and gives both ways
out: correct it, or delete it, with what deleting it resets and for whom. For a link it says to put a
regular file or folder in its place, or to make the change by hand. When several files are
refused at once, it names each. A setting changed in the app shows the message in a toast or beside
the control. The answers given while a vault is set up are the exception: a refusal there is only
logged, and the set-up goes on. A vault's reminders wait until its file is corrected, and only the
log says so.

So a corrupt file does refuse every write until a person acts, and that is accepted: the message
says how to end it, deleting the file needs nothing but the file manager, and nobody is stranded in
the set-up. Replacing it ended the refusal by discarding what the person had written, without
telling them.

Just before the rename the file is read once more, and that read and the rename are one synchronous
step. If the text changed since the merge, Holi merges again into the new text, so a save made
during a write is kept, and a mistake saved then refuses. A reminder mark is synchronous too and
runs in the same process, so it comes wholly before that step or wholly after it, and neither the
mark nor the setting is lost.

## Consequences

Settings cannot be changed in Holi while their file is broken, and the person has to correct it by
hand or delete it. Reading is unchanged: until then a file that does not parse counts as empty, and
a linked one still applies, so nobody loses the settings they have.

A write to several files is not one transaction. When one of them is refused, the others may have
been written. The refusal is reported once every file has been tried.

A save by another program that lands between the last read and the rename that follows it at once is
still replaced.

A theme is read leniently, so a half-typed declaration inside a complete block is not a fault and
is dropped at the next write, as before.

Seeding creates files that are missing and does not use this function. A file it has no permission
to read counts as present. An editor in Holi and the agent write the text they are given and are
not refused.

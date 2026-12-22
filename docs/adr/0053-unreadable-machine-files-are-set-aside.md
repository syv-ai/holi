# 0053: An unreadable approvals file is set aside by the shared store

- Status: Proposed
- Date: 2026-12-22

## Context

Holi keeps what this machine approved in two files in the app data folder: `holis.json` (each
Holi's approval and its runs) and `schedules.json` (each automation's approval, last run and run
history). Both hold every vault of the machine in one document and both go through
`jsonFileStore` (`main/json-file-store.ts`), which read a file that is not JSON as `null`. The
two parsers answered `null` with an empty document. That is the safe direction for a read, since
nothing runs unapproved, but the next approval then wrote the empty document plus one entry over
the file, and the approvals and run records of every vault were gone. Neither file carried a
version, so a file in a later format met the same lenient parser: its content was dropped at the
first write.

Scheduled Gmail send already decided this for its own file
([ADR 0046](0046-machine-local-scheduled-send.md)): an unreadable file is set aside and kept, a
file from a newer Holi is left alone. It does so with code of its own around the store.

The store's other callers fall in three groups. Some refuse a file they cannot read and never
write over it: mail markers, the invitation journal, reminder receipts, commit provenance,
subscriptions, the vault's `.claude/settings.json`. The agent harness file reads as empty with a
note that it was unreadable, and every write is refused until the file is fixed or reset. The
rest read it as empty and replace it at the next write: the vault registry, a vault's Google
accounts, community plugin installs and consents, app grants, hook allowances, meeting profiles,
the speech service, the agent's inbox, session history and turn log, link previews, the browser
zoom, update preferences.

The store writes a temporary file and renames it over the old one, without `fsync`. A crash of
the process therefore cannot leave half a file, but a power loss can, and that is the file this
record is about. Two Holi processes never share these files: the app holds a single-instance
lock.

## Options considered

- Where the rule lives: in each plugin, as scheduled send has it, or in the shared store. Three
  copies of the same rename and the same version check would drift, and the ordering that makes
  it safe (the rename has to be serialized with writes to the same file) is the store's to give.
- Scheduled send: move it onto the store's guard now, or leave it. Its own code also makes every
  read of the schedule wait for a save that has started, which an account change during a save
  depends on. The guard does not give that order, the file decides whether real mail is sent, and
  the move is not needed for these two files.
- Who is guarded: every caller of the store, or the callers that ask. Caches lose nothing when
  they start over, and the callers that refuse a bad file chose not to start empty. One default
  for all would change what every other file does in a fix for two.
- What a newer file is: any shape the parser does not know, or a top-level `version` above the
  caller's own. An unknown shape cannot be told from damage, so only a declared version can say
  "newer". Holi writes a version as a number, so a `version` of any other type is not one: the
  file is not refused and the parser reads it as it reads any key it does not know. Treating it
  as newer would let one stray key lock a file that is otherwise readable.
- A byte order mark: set the file aside, or read past it. A file repaired by hand is the likely
  source, and setting the repair aside again helps nobody.
- A version field in the two files now: write `version: 1` as a top-level key, wrap the document
  as `{ version, vaults }`, or write nothing and read an absent version as 1. Wrapping changes
  what an older build reads: it would take `vaults` for a vault and drop every approval at its
  next write. A top-level key beside the vaults is dropped by an older build's next write without
  harm, but it buys nothing today, because absent already means 1, and it puts a key that is not
  a vault into a type that is a map of vaults.
- A newer or stuck file: read it as empty and refuse only the write, or refuse both. Reading as
  empty shows every Holi as new and then fails the approval that follows.
- How the person is told: the activity log, a desktop notification as scheduled send gives for
  a lost schedule, or a view. The system shows a notification only when no Holi window has the
  focus, and a file is set aside when a plugin first reads it, which is usually with Holi in
  front; a notice that holds belongs in the two views, which are hidden behind flags and due a
  redesign.
- The name of the file set aside: the time alone, as scheduled send has it, or the time and a
  random id. Two files set aside in the same millisecond would share a name, and a rename
  replaces its target without a word.

## Decision

`jsonFileStore` takes an optional `guard: { version, onSetAside }`. A guarded store holds a JSON
object. When its file exists and is not one (empty, not JSON, an array, a bare value), or its
parser throws `JsonFileUnreadableError`, the store renames the file to
`<name>.unreadable-<time>-<random id>` in the same folder, calls `onSetAside` with that path and
reads once more. The caller's parser says what a missing file means, as before. A reader that
meets damage does not rename: it joins the store's per-file write queue, and there the file is
read again and renamed only if it is still damaged. So several readers set one damaged file
aside once, and a good file written in between is never moved away. If the second read is
refused as well, the read fails; the store does not try again. A byte order mark at the start
of a guarded file is skipped. Files set aside are kept; nothing reads them back or removes them.

When the object's top-level `version` is a number above the guard's, the file is from a newer
Holi: reads and updates reject with `JsonFileUnreadableError` (`reason: 'newer'`) and the file is
not touched. When a damaged file cannot be set aside (the folder cannot be written), they reject
with `reason: 'stuck'` and the file is not touched either. A damaged file that is gone when the
rename runs is read as missing.

`holis.json` and `schedules.json` are guarded at version 1 (`holis/main/store.ts`,
`automations/main/store.ts`). Neither writes a version: a file without one is version 1, so what
this build writes is byte for byte what earlier builds wrote and read. The first format change
writes `version: 2` as a number at the top level, which every build from this one on leaves
alone.

The two plugin stores turn the store's rejection into the capability error `UNAVAILABLE` with a
sentence of their own, so the CLI and the renderer get a reason. Removing a Holi or an automation
reads the store before it deletes anything in the vault, so it refuses with that reason and the
files stay.

Scheduled send keeps its own copy of the rule for now. Moving it is a change of its own, to be
reviewed alone.

Both plugins write one line to the activity log when a file is set aside (`ctx.log`, level
`warn`, the path of the file set aside as the detail). Neither shows anything else.

## Consequences

After a file is set aside, every Holi on this machine needs approval again, or every automation
is off until it is turned on again, in every vault, and the run history shown starts empty. The
activity log line is the only notice. It lands in the vault that was active when the file was
read, and the log is a ring of 2000 lines in memory, shown in the bottom panel's Output and gone when Holi
quits. After a restart only the `.unreadable-` file in the app data folder tells what happened.
Getting the old approvals back means repairing that file by hand and putting it back while Holi
is closed.

Files set aside are never pruned.

A damaged file is now set aside at the first read, such as listing the Holis, where it used to
be replaced at the first write.

A newer or stuck file makes every call that reads it fail with `UNAVAILABLE`: the Holis and
automations lists do not load, nothing is approved, removed or run. The scheduler logs the
failed check on each of its ticks.

An older build opens what this build writes as before. It knows nothing of the files set aside
and leaves them. It still replaces a damaged or newer file at its next write.

The guard covers the document, not its entries. An entry inside a readable file that the parser
does not recognise (a vault that is not an object, a run without its fields) is still dropped at
the next write.

The store's other callers are unchanged, scheduled send included. Those that read an unreadable
file as empty still replace it; the ones that hold consent (app grants, community plugin
consents, a vault's Google accounts) are candidates for the same guard. The vault registry is
not, as the guard stands: its file is a list, and the guard sets any list aside, so it would
have to allow a list first.

A parsed handle with `cache: true` does not see a file damaged behind its back, as it does not
see any other edit made outside the store.

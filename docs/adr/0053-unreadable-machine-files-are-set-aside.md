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
file from a newer Holi is left alone. It did so with code of its own around the store.

Of the store's other callers, some refuse a file they cannot read and never write over it (mail
markers, the invitation journal, reminder receipts, commit provenance, subscriptions, the vault's
`.claude/settings.json`), and the rest read it as empty and replace it at the next write (the
vault registry, a vault's Google accounts, community plugin installs and consents, app grants,
hook allowances, meeting profiles, the agent's inbox and session history, link previews, the
browser zoom, update preferences).

## Options considered

- Where the rule lives: in each plugin, as scheduled send had it, or in the shared store. Three
  copies of the same rename and the same version check would drift, and the ordering that makes
  it safe (the rename has to be serialized with writes to the same file) is the store's to give.
- Who is guarded: every caller of the store, or the callers that ask. Caches lose nothing when
  they start over, and the callers that refuse a bad file chose not to start empty. One default
  for all would change what every other file does in a fix for two.
- What a newer file is: any shape the parser does not know, or a top-level `version` above the
  caller's own. An unknown shape cannot be told from damage, so only a declared version can say
  "newer".
- A version field in the two files now: write `version: 1` as a top-level key, wrap the document
  as `{ version, vaults }`, or write nothing and read an absent version as 1. Wrapping changes
  what an older build reads: it would take `vaults` for a vault and drop every approval at its
  next write. A top-level key beside the vaults is dropped by an older build's next write without
  harm, but it buys nothing today, because absent already means 1, and it puts a key that is not
  a vault into a type that is a map of vaults.
- A newer or stuck file: read it as empty and refuse only the write, or refuse both. Reading as
  empty shows every Holi as new and then fails the approval that follows.
- The name of the file set aside: the time alone, as scheduled send had it, or the time and a
  random id. Two files set aside in the same millisecond would share a name, and a rename
  replaces its target without a word.

## Decision

`jsonFileStore` takes an optional `guard: { version, onSetAside }`. A guarded store holds a JSON
object. When its file exists and is not one (not JSON, an array, a bare value), or its parser
throws `JsonFileUnreadableError`, the store renames the file to
`<name>.unreadable-<time>-<random id>` in the same folder, calls `onSetAside` with that path and
reads the file as missing. The caller's parser says what missing means, as before. The rename
runs in the store's per-file write queue after reading the file again, so several readers set
one damaged file aside once and a write can never land between the check and the rename. Files
set aside are kept; nothing reads them back or removes them.

When the object's top-level `version` is a number above the guard's, the file is from a newer
Holi: reads and updates reject with `JsonFileUnreadableError` (`reason: 'newer'`) and the file is
not touched. When a damaged file cannot be set aside (the folder cannot be written), they reject
with `reason: 'stuck'` and the file is not touched either. A file that vanished before the rename
is read as missing.

`holis.json` and `schedules.json` are guarded at version 1 (`holis/main/store.ts`,
`automations/main/store.ts`). Neither writes a version: a file without one is version 1, so what
this build writes is byte for byte what earlier builds wrote and read. The first format change
writes `version: 2` at the top level, which every build from this one on leaves alone.

Scheduled send uses the same guard in place of its own code. What it decided stays: its messages
for a newer and a stuck file, and telling the person once that the schedule was lost.

Both plugins write the event to the activity log (`ctx.log`, level `warn`, the path of the file
set aside as the detail). Neither has UI for it: their views are hidden behind flags and due a
redesign.

## Consequences

After a file is set aside, every Holi on this machine needs approval again, or every automation
is off until it is turned on again, in every vault, and the run history shown starts empty. The
activity log entry is the only notice, and it lands in the vault that was active when the file
was read. Getting the old approvals back means repairing the file set aside by hand and putting
it back while Holi is closed.

A damaged file is now set aside at the first read, such as listing the Holis, where it used to
be replaced at the first write.

A newer or stuck file makes every call that reads it fail: the Holis and automations lists do
not load, nothing is approved and nothing runs. The scheduler logs the failed check on each of
its ticks.

An older build opens what this build writes as before. It knows nothing of the files set aside
and leaves them. It still replaces a damaged or newer file at its next write.

The guard covers the document, not its entries. An entry inside a readable file that the parser
does not recognise (a vault that is not an object, a run without its fields) is still dropped at
the next write.

The store's other callers are unchanged. Those that read an unreadable file as empty still
replace it; the ones that hold consent (app grants, community plugin consents, a vault's Google
accounts, the vault registry) are candidates for the same guard.

A parsed handle with `cache: true` does not see a file damaged behind its back, as it does not
see any other edit made outside the store.

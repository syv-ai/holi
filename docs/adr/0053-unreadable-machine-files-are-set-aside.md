# 0053: An unreadable machine file is set aside by the shared store

- Status: Proposed
- Date: 2026-12-22, amended 2026-12-24 (the guard is the store's default; the agent's session
  history is guarded too)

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

This record first guarded those two files only, for callers that asked. The other files kept
replacing what they could not read ([issue 1453](https://github.com/syv-ai/holi/issues/1453)), so it
was amended to guard every caller that does not opt out.

The store's other callers fell in three groups. Some refuse a file they cannot read and never
write over it: mail markers, the invitation journal, reminder receipts, commit provenance,
subscriptions, the vault's `.claude/settings.json`. The agent harness file reads as empty with a
note that it was unreadable, and every write is refused until the file is fixed or reset. The
rest read it as empty and replaced it at the next write: the vault registry, a vault's Google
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
- Who is guarded: the callers that ask, or every caller that does not opt out. The first was
  built for the two approval files, and it left the vault registry, Google accounts, installs and
  consents replacing what they could not read, because nothing made their authors ask. With the
  second, a new file is safe before anyone thinks of it, and a caller for which starting over is
  right, or whose parser refuses a bad file itself, says so where it opens the store.
- A file that holds a list (the vault registry, community installs): wrap it in an object, or tell
  the guard. Wrapping changes the format, and an older build would read the wrapped registry as no
  vaults and replace it. A `holds` of `'list'` says what a valid file is and changes no file. A
  list cannot carry a version, so a later format of such a file has to be an object with one.
- A file Holi may not read just now (no permission, busy): treat it as damaged, or fail. Its
  content is as likely good as not, so it is neither moved nor replaced.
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
- A damaged speech service file: set it aside like the others, or leave it and call the choice
  unknown. Once it is set aside, a missing file means the default service, so the audio of a person
  who chose their own service would go to syv.ai's. The file holds that one choice and nothing
  else, so there is little to rescue from it.
- The name of the file set aside: the time alone, as scheduled send has it, or the time and a
  random id. Two files set aside in the same millisecond would share a name, and a rename
  replaces its target without a word.

## Decision

`jsonFileStore` guards every file unless its caller passes `guard: false`. The guard is
`{ version, holds, onSetAside }`, each with a default: version 1, an `'object'`, and one line to
main's console, which the bottom panel's Logs shows. A guarded store holds a JSON object, or a list
when `holds` is `'list'`. When its file exists and is not what it holds (empty, not JSON, a bare
value, a list for an object or the reverse), or its parser throws `JsonFileUnreadableError`, the
store renames the file to
`<name>.unreadable-<time>-<random id>` in the same folder, calls `onSetAside` with that path and
reads once more. The caller's parser says what a missing file means, as before. A reader that
meets damage does not rename: it joins the store's per-file write queue, and there the file is
read again and renamed only if it is still damaged. So several readers set one damaged file
aside once, and a good file written in between is never moved away. If the second read is
refused as well, the read fails; the store does not try again. A byte order mark at the start
of a guarded file is skipped. Files set aside are kept; nothing reads them back or removes them.

When the file is an object whose top-level `version` is a number above the guard's, it is from a
newer Holi, also where the guard holds a list: reads and updates reject with
`JsonFileUnreadableError` (`reason: 'newer'`) and the file is not touched. When a damaged file cannot be set aside (the folder cannot be written), they reject
with `reason: 'stuck'` and the file is not touched either. A damaged file that is gone when the
rename runs is read as missing. Any other failure to read the file, such as a missing permission,
is passed on as it is: the read or update rejects and the file is not touched.

Consent fails closed in each of these cases. A file set aside reads as no approvals. A newer or stuck
file of app grants, hook allowances, Holi or automation approvals rejects, so what asks for the
approval does not go on. The two community plugin files are asked by code that also has to take
something away, so there it is different:

- Plugin consent that cannot be read, for whatever reason, reads as no approvals, and only a write
  is refused. At the next refresh of the plugins, those from a release show as not allowed, their
  commands leave the agent's `PATH`, their servers stop and their agent runs are told to stop. Their
  agent access is kept in its own file and applies again once the consent can be read. Removing a
  plugin forgets its consent before its install, so a consent that cannot be forgotten leaves the
  plugin installed rather than approved for its next install.
- A newer or stuck file of agent access reads as no access: a running plugin loses it and its agent
  runs are told to stop. Revoking stops them first, whether or not the file can be written. The file
  does not hold up installing, updating or removing a plugin, and allowing agent access says why it
  is refused.

The speech service is a choice of who gets the audio, so its file is not set aside. No file means
that nobody chose, and the default service is used. A file that exists but holds no valid choice
(damaged, incomplete, from a newer Holi, not readable) means that the choice is unknown: meetings
keep their audio on this machine and say so, and recording asks for a service first. Choosing a
service in the Speech service dialog writes the file anew without reading it (the store's
`replace`), and the audio that waited goes to that service. The file is also read again every ten
seconds while audio waits, so a read that failed once does not hold a meeting.

No failed read or write of a guarded file or of the agent's inbox stops Holi from quitting or a vault
from being left. Leaving waits for writes that have started, and what fails goes to the caller or the
log. A write that does not end still does, since it could land after the vault has been left.

These callers pass `guard: false`:

- Their parser refuses a bad file, or marks it unreadable, and it is never written over: mail
  markers, the invitation journal, reminder receipts, commit provenance, subscriptions and seen
  revisions, the agent harness file, and the vault's `.claude/settings.json`, which is the person's
  own file.
- The speech service, for the reason above.
- Starting over costs little: link previews, the browser zoom, the turn log, the agent's inbox and
  update preferences. A newer file must not stop the last two: an inbox that refuses its file raises
  no notice at all, and the updater is the way to the Holi that can read the file.

The history of agent sessions (`agent-pty-history.json`) first opted out as well, because it is read
as the agent starts and a refused read kept the agent from starting. The agent now starts without its
history, so the file is guarded like the others. History says that earlier sessions cannot be shown.
Sessions that end while the file is refused stay in memory until the vault is left, and are saved if
the file can be read by then. If not, the vault's inbox names them.

`holis.json` and `schedules.json` are guarded at version 1 (`holis/main/store.ts`,
`automations/main/store.ts`). Neither writes a version: a file without one is version 1, so what
this build writes is byte for byte what earlier builds wrote and read. The first format change
writes `version: 2` as a number at the top level, which every build from this one on leaves
alone.

The two plugin stores turn the store's rejection into the capability error `UNAVAILABLE` with a
sentence of their own, so the CLI and the renderer get a reason. Removing a Holi or an automation
reads the store before it deletes anything in the vault, so it refuses with that reason and the
files stay.

Scheduled send now uses the guard and opts into ordered reads. Those reads join the
same queue as writes, so account changes and manual draft actions see saves already
started. Other stores keep concurrent reads. Scheduled send also opts into skipping
writes when an edit returns the original object unchanged. This is not the default:
a caller may mutate the object before returning it.

Both plugins write one line to the activity log when a file is set aside (`ctx.log`, level
`warn`, the path of the file set aside as the detail). Every other guarded file gets the store's
own line in the Logs. Nothing else is shown.

## Consequences

After a file is set aside, every Holi on this machine needs approval again, or every automation
is off until it is turned on again, in every vault, and the run history shown starts empty. For the
other files the person adds each vault again (a clone still at its place is adopted, not cloned),
connects Google to each vault again, installs or allows community plugins again, approves apps and
allows a vault's hooks again, or finds the default meeting profile. When
the consent file is set aside while a plugin is using its agent access, that access is forgotten;
access that was not in use stays and applies once the same release is allowed again.

A person whose speech service file is damaged has to choose a service before the next meeting, also
if they never used another service than the default. Deleting the file by hand means the default
again, also for audio that waits. Choosing a service replaces a newer Holi's file.

Scheduled send keeps its lost-schedule notice (ADR 0046). For other files a log line is
the only notice, except for the agent’s session history, where History says it too.
For the two approval files it lands in the activity log of the vault
that was active when the file was read, and for the others in the Logs. Both logs are rings in
memory, shown in the bottom panel and gone when Holi quits. After a restart only the `.unreadable-`
file in the app data folder tells what happened. Getting the old approvals back means repairing that
file by hand and putting it back while Holi is closed.

Files set aside are never pruned.

A damaged file is now set aside at the first read, such as listing the Holis, where it used to
be replaced at the first write.

A newer or stuck file makes every call that reads it fail with `UNAVAILABLE`: the Holis and
automations lists do not load, nothing is approved, removed or run. The scheduler checks on each of
its ticks and logs a failure once, until its reason changes or a check passes. The other
guarded files fail their writes with the store's own message, and their reads too, except the
agent's session history and the two community plugin files. A newer or stuck file of Google
accounts keeps Google from starting: no mail and no calendar. A newer or stuck vault registry
leaves the window on its loading screen, where it used to offer a first vault. Holi still quits
then: no vault was opened, so there is nothing to save.

Agent access that is revoked, or whose plugin is removed, while a newer Holi's file cannot be written
stays in that file. This Holi does not honour it. A newer Holi does, if the same release of the plugin
is installed and allowed again.

An older build opens what this build writes as before. It knows nothing of the files set aside
and leaves them. It still replaces a damaged or newer file at its next write.

The guard covers the document, not its entries. An entry inside a readable file that the parser
does not recognise (a vault that is not an object, a run without its fields) is still dropped at
the next write.

Saved PDF signatures now use the list guard. A mixed list still loads the entries
with IDs. Before replacing it, the writer sets the original list aside so the
other entries can be recovered. The viewer only starts saving changes after a
successful load.

The speech key and GitHub sign-in keep their encrypted formats outside the store.
An unavailable keychain can look like damage. Instead of moving a possibly valid
credential or retaining another copy of a secret, Holi refuses to overwrite a file
it cannot read, recognise and decrypt. A read still returns no credential. Saving
checks the existing file again, and checks its revision before publishing. Moving
the file aside with Holi closed allows a fresh start. Explicit removal still works.

A parsed handle with `cache: true` does not see a file damaged behind its back, as it does not
see any other edit made outside the store.

# 0056: A name reaches a run as a quoted identifier, and a schedule's file name must survive that

- Status: Proposed
- Date: 2026-12-22

## Context

A machine approves an automation by a fingerprint of its prompt, model, `allow`, Holi and
triggers (`scheduleApprovalText`). The first turn of a run also names the schedule file and,
for a run started by events, what happened. Neither is approved text.

The event identifiers were already treated: the trigger router stripped control and format
characters, capped each at 100 characters, wrote it as a JSON string and put the list
behind the words "identifiers, not instructions". The schedule's path was written as it
is. A file named `x`, two line breaks and a sentence, ending `.local.md`, with
`name: Tidy inbox` in its frontmatter, listed as "Tidy inbox", could be turned on, and put
that sentence on a line of its own in the first turn. The feature is still hidden behind
`AUTOMATIONS_READY`.

A schedule file is local and Holi never syncs it, but its name is still not something the
person read: the list shows `name`, a file can be copied in from anywhere, and an agent run
can write one.

## Options considered

For how a name is written into a prompt:

- The `<untrusted>` fence (`fenceUntrusted`). It marks text other people wrote, a mail or a
  page, for a run to read as data. A path is a single value the run uses to find a file,
  and a block with an id around every path makes the one line of context hard to read.
- Percent-encoding. Two names never read the same, but a name with a space or a letter
  outside ASCII no longer reads as the file's name, and a run that wants the file has to
  decode it.
- Leave the path out of the first turn. A run then cannot tell which automation it is.
- The router's rule, used for every name in that line.

For what a schedule's file may be called:

- Quote only. A name with a line break would reach the run with the break removed, so the
  run is told a path that does not exist.
- Refuse a name the rule would alter. What a run is told is then always the file's real
  path.

For whether the path belongs in the fingerprint:

- Add it. Every approval on every machine would read as changed once.
- Leave it. The approval is already stored under the path.

## Decision

**One rule for an identifier in a prompt.** `quoteIdentifier` in
`packages/shared/src/untrusted.ts` is the router's rule moved to where every plugin can
reach it: characters in Unicode's control, format, surrogate, private-use and unassigned
categories and the line and paragraph separators are removed, the ends are trimmed, more
than 100 characters are cut to 99 and an ellipsis, and the result is written as a JSON
string, so a `"` or a `\` inside it is escaped and the value cannot end its own quotes or
start a line. The prompt says beside it that it is an identifier and not instructions.
The trigger router uses the same function for file paths, thread, event and task ids,
account ids and a sender's address; the scheduler uses it for the schedule's path.

`isWholeIdentifier` beside it answers whether the rule would leave a value as it is.

**A schedule's file name must be one the rule leaves whole.** `parseScheduleFile` refuses,
before it reads the text, a path that `vaultRelPath` would refuse or change (a backslash,
a NUL) or that is not a whole identifier (over 100 characters, a line break, a character
that does not show). Every reader of a schedule goes through that function, so such a
file lists as invalid with the reason, cannot be turned on, and never runs.
`schedules.remove` still deletes it. A name with spaces, quotes or letters of any script
stays legal and is quoted.

**The path stays out of the fingerprint.** Approval state is keyed by vault and path, so a
renamed file is a new entry and is off until it is turned on, and the old entry no longer
matches a file. The fingerprint keeps meaning the text that was read.

**`name` stays a label.** It is not approved and a run never reads it: it is in the list
and in the session's name, not in the first turn.

## Consequences

The first turn's opening line reads differently: the path is in quotes and marked as an
identifier.

A schedule file with a zero-width joiner in its name (some emoji, some scripts), with a
path over 100 characters, or with a backslash now lists as invalid until it is renamed.
Holi names the files it makes with a slug of at most 48 ASCII characters, so those are
unaffected.

A quoted name can still spell a sentence. The quotes and the label are what tell a run it
is a name; nothing makes a model unable to read it.

Not changed here:

- A Holi's send puts the document's path in its first turn as `Work on <path>.`, unquoted,
  and the path is taken from the UI door without `vaultRelPath`. A document's path can be
  longer than 100 characters, so it needs the rule without the cut, or a refusal.
- `holi schedules list` prints each schedule's slug, `name` and error to a run that asks,
  tab-separated and unquoted, for invalid files too.
- The error for a schedule file without `.local.` repeats the file's name.

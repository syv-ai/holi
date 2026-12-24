# 0056: A name reaches an automation's run as a quoted identifier, and a schedule's file name must survive that

- Status: Proposed
- Date: 2026-12-22

## Context

A machine approves an automation by a fingerprint of its prompt, model, `allow`, Holi and
triggers (`scheduleApprovalText`). The first turn of a run also names the schedule file and,
for a run started by events, what happened. Neither is approved text.

The event identifiers were already treated: the trigger router removed control and format
characters, cut each at 100 characters, wrote it as a JSON string and put the list behind
the words "identifiers, not instructions". The schedule's path was written as it is. A
file named `x`, two line breaks and a sentence, ending `.local.md`, with `name: Tidy inbox`
in its frontmatter, listed as "Tidy inbox", could be turned on, and put that sentence on a
line of its own in the first turn. The feature is still hidden behind `AUTOMATIONS_READY`.

A schedule file is local and Holi never syncs it, but its name is still not something the
person read: the list shows `name`, a file can be copied in from anywhere, and an agent run
can write one.

## Options considered

For how a name is written into the first turn:

- The `<untrusted>` fence (`fenceUntrusted`). It marks text other people wrote, a mail or a
  page, for a run to read as data. A path is a single value the run uses to find a file,
  and a block with an id around every path makes the one line of context hard to read.
- Percent-encoding. Two names never read the same, but a name with a space or a letter
  outside ASCII no longer reads as the file's name, and a run that wants the file has to
  decode it.
- Escaping what does not show, as the vault's prompt hook does for the open document's
  path (`shown` in the shipped `user-prompt-submit.mjs`: a cut at 200, then backticks, or a
  JSON string with each such character written as `\uXXXX`). Nothing is lost and no name
  has to be refused, but the run is told a spelling it must decode to reach the file, and
  the router's identifiers would have changed form. Removing was already the scheduler's
  rule, and refusing the few names it alters keeps what a run is told equal to the path.
- Leave the path out of the first turn. A run then cannot tell which automation it is.
- The router's rule, used for every name in that line.

For what a schedule's file may be called:

- Quote only. A name with a line break would reach the run with the break removed, so the
  run is told a path that does not exist.
- Refuse a name the rule would alter. What a run is told is then always the file's real
  path.

For where the refusal sits:

- In `parseScheduleFile`, before the text is read. The file then opens as an empty
  automation, and the person cannot see what they are asked to rename.
- Beside the other reasons a schedule that parsed cannot run (`errorOf` in the scheduler).

For whether the path belongs in the fingerprint:

- Add it. Every approval on every machine would read as changed once.
- Leave it. The approval is already stored under the path.

## Decision

**The automations first turn writes every name by one rule.** `quoteIdentifier` in
`packages/shared/src/untrusted.ts` is the router's rule moved to where every plugin can
reach it: characters in Unicode's control, format, surrogate, private-use and unassigned
categories and the line and paragraph separators are removed, the ends are trimmed, and
the result is written as a JSON string, so a `"` or a `\` inside it is escaped and the
value cannot end its own quotes or start a line. It does not shorten. The prompt says
beside it that it is an identifier and not instructions. The scheduler uses it for the
schedule's path. The trigger router uses it for file paths, thread, event and task ids,
account ids and a sender's address, after its own cut to 100 characters, which is the
budget of its one line and never splits a character written as two code units.

It is not Holi's only way of writing a path for a run: the vault's prompt hook has its
own, described above, a Holi's memory blocks percent-encode file names, and a document
sent to a Holi is written by `quoteExactIdentifier`
([ADR 0066](0066-a-document-sent-to-a-holi-is-a-file-in-the-vault.md)).

`isWholeIdentifier` beside it answers whether the rule would leave a value as it is.

**A schedule's file name must be one the rule leaves whole.** `scheduleFileNameError` in
`packages/shared/src/schedule.ts` gives the reason a path cannot be named to a run, or
null: it holds a line break or a character that does not show, or it is a path
`vaultRelPath` refuses or changes (a backslash). Length is not a reason. The parser does
not look at the path. The scheduler's `errorOf`, which every status, `enable`, `run` and
check reads, answers that reason for a file that parsed, so the file lists as invalid with
its name, time and prompt still shown, has no fingerprint, cannot be turned on, and never
runs. `schedules.remove` still deletes it.

**The path stays out of the fingerprint.** Approval state is keyed by vault and path, so a
renamed file is a new entry and is off until it is turned on, and the old entry no longer
matches a file. The fingerprint keeps meaning the text that was read.

**`name` stays a label.** It is not approved and it is not part of the first turn. A run
can still read it: `holi schedules list`, which a vault allows its runs, prints it, and it
is in the session's name, which `holi agent sessions` prints.

## Consequences

The first turn's opening line reads differently: the path is in quotes and marked as an
identifier.

What a file name may hold. Refused: a line break, a tab, a soft hyphen, zero-width and
direction marks, a byte order mark, a word joiner, private-use and unassigned code points,
an emoji joined with a zero-width joiner, a flag written as a tag sequence, and a
backslash. Allowed: letters of any script, composed or decomposed (`é` either way),
spaces, quotes, colons, an emoji with a variation selector or a skin tone, and a flag
written as two regional indicators. A name of any length is allowed. Holi names the files
it makes with an ASCII slug of at most 48 characters, plus `-2`, `-3` and so on when the
name is taken, so those are unaffected.

A quoted name can still spell a sentence. A file name of one line reaches the run inside
the quotes, and the person turning the automation on sees `name`, not the file name. The
quotes and the label are what tell a run it is a name; nothing makes a model unable to
read it.

Not changed here:

- The router tells a run a document's path cut to its budget, so a changed file whose path
  is longer does not exist as told.
  Changed since: the router cuts no name. It names at most five causes, leaves out a whole
  cause that would take the line past 800 characters, and counts the ones it left out.
- A Holi's send puts the document's path in its first turn as `Work on <path>.`, unquoted,
  and the path is taken from the UI door without `vaultRelPath`.
  [ADR 0066](0066-a-document-sent-to-a-holi-is-a-file-in-the-vault.md) changes that.

Changed since, and described in `docs/architecture.md`: `holi schedules list` writes each
schedule's slug, `name` and error quoted and on one line, and the error for a schedule file
without `.local.` writes the file's name by this rule. An automation's
page shows its file's path as well as its `name`.

# 0049: A Holi's memory reaches a run as notes, and a run keeps only its own

- Status: Proposed
- Date: 2026-12-22

## Context

A machine approves a Holi's soul, model, `allow`, `accepts` and agent. Its memory (`MEMORY.md` and
the topic notes beside it) is not approved: its own runs write it, a person can edit the file, and a
pull brings a teammate's version. It is meant to reach a run as notes, facts and not instructions.

Two things let it carry instructions past the approval while the feature is still hidden behind
`HOLIS_READY`:

- The system prompt put the memory text and the topic file names between a plain `<memory>` and
  `</memory>`. A remembered line holding `</memory>` and then `<soul>…</soul>` ended the block and
  placed its own text outside it, where it read as standing instructions. `recall` and `search`
  printed the same text to a run with no marking at all.
- Every run was allowed `holi holis remember`, `revise`, `forget`, `recall` and `search` without a
  prompt, for any Holi id. One Holi's run, or an automation's run of it, could write another Holi's
  memory unasked, so text one Holi was talked into could become another's notes.

## Options considered

For the block:

- Refuse or rewrite such text when it is written (`remember`, `revise`, the page's save). It cannot
  be enough: a person or a pull writes `MEMORY.md` without any command. It would also change what a
  person typed in a file they own.
- Wrap the memory in the Google plugin's `<untrusted>` fence as a new source. The mechanism is
  right, but the label is not: that fence marks what other people wrote in a mail or an event, and
  a Holi's memory is its own notes, which it should use.
- Escape every `<` in the memory. A fact such as "wrap the total in `<b>`" would reach the run
  altered, and `revise` and `forget` find a line by its text.
- The fence's two parts, reused on a `memory` block wherever memory text reaches a run.

For whose memory a run writes:

- Name the Holi in the allow rule only. A rule matches a command's text, which a compound command
  or a script gets around, and nothing would be refused, only asked.
- Main refuses every memory write from a session it does not know as that Holi's run. A plain agent
  session the person is driving, and a run resumed into a new job, would lose a command they may
  rightly use, and a person's own terminal cannot be told from a session without a job.
- Main refuses a write when it knows the calling run belongs to another Holi, and the allow rule
  names the Holi.

For how main learns that an automation's run is a Holi's:

- The scheduler launches the run and then tells Holis its job. Two calls, of which the second can
  be left out or have its failure swallowed with nothing noticing.
- Holis starts the run and records the job in the same call, and no longer hands out the system
  prompt and rules a caller would need to start one itself.

## Decision

**Memory text is fenced wherever these commands and the prompt hand it to a run.** `fenceId` and
`defuseTags` in `packages/shared/src/untrusted.ts` are the two parts of `fenceUntrusted`, now
exported. A memory block is `<memory id="…">` to `</memory id="…">` with an id drawn for that
block, and inside it the `<` of a tag named `soul`, `memory_rules` or `memory` is written `&lt;`.
Four places build one:

- `holiSystemPrompt`, around the loaded `MEMORY.md` and Holi's own lines about it.
- `recall`, around the file it prints.
- `search`, around each line it finds, on one line, so a line picked out of `--json` still carries
  its marking.
- `forget`, around the line it removed and prints back.

A closing tag in the text therefore cannot be the block's: it is defused, and a lookalike spelling
does not carry an id no earlier run could have read. The prompt says so of its own block, and the
memory rules in the prompt say that what the commands print back is notes between `memory` tags.
The person's terminal sees the same fenced output, as it does from the Google commands; the Holi's
page reads the files through `holis.files`, unfenced. Nothing changes at write time, and
`MEMORY.md` keeps what was typed.

**What counts as a tag.** `defuseTags` matches `<`, any whitespace, an optional `/` and whitespace,
and one of the names in any case, when the next character is not a letter, digit, underscore or
dash. What follows the name does not matter, so no attribute, missing `>` or odd character lets a
tag through. `<memory_limit>`, `<memory-map>`, `<soulmate>` and `Vec<MemoryRules>` are left alone;
`List<Memory>` and `cache < memory size` are defused. The names are escaped, and the pattern has one
way to read a run of whitespace, so its time grows with the length of the text. `fenceUntrusted`
uses the same function. Against what it did before, it no longer rewrites a longer name that starts
with `untrusted` (`<untrustedly>`, `<untrusted_x>`, `<untrusted-x>`) and rewrites everything else
it did.

**File names are shown encoded.** A name from `memory/` reaches a run in a block's `file` attribute
and in `search`'s `file` field and first column. Each path segment is percent-encoded
(`encodeURIComponent`), so `memory/nordlys.md` reads as it is and a name holding a space, `<`, `"`,
a line break or a letter outside ASCII reads as its bytes. Two different names never read the
same.

**The prompt lists only the topic notes the commands can name.** `holiSystemPrompt` is given the
topics `topicName` accepts (letters, digits, spaces, dots, underscores and dashes), which are the
ones `recall --topic` can read. A file in `memory/` named otherwise, by hand, stays out of the
prompt. It is still listed by `holis.files` for the Holi's page and still read by `search`.
`recall` cannot read it; that is unchanged.

**`revise` and `forget` find a line by what the run was shown.** When the text to find matches no
line as typed, it is tried once more with `&lt;` read as `<`.

**The soul is left as it is.** It is the approved text and already the instructions; a soul that
closes its own block gains nothing it did not have, and what it says is what the person was shown.

**A memory rule names its Holi.** A run started for a Holi on Claude Code or Codex is given
`Bash(holi holis <verb> <id>:*)` for the five memory verbs (`holiMemoryRules` in
`packages/shared/src/holi.ts`), not the verb for every id. `isHoliRunRule` beside it is how the
agent plugin's `vaultSandbox` recognises these rules, and the report rule, as ones it passes over;
both read the id grammar from the one definition.

**Holis starts every run of a Holi and records its job.** A send does it in `Holis.send`. An
automation's run goes through `Holis.run` (`holis.run`, UI door, so a run cannot call it). It
compares the approval text the caller sends with the Holi's text as its files are now, for the
agent the caller names, and starts nothing when they differ. It then builds the system prompt, adds
the Holi's rules and its memory rules to the caller's own (none of them on Pi), launches on that
agent, and records the job. When the record cannot be written it stops the run and answers a
failure; when the stop fails too, the failure names the session that is still running.

`Holis.run` does not look at whether this machine approved the Holi. For an automation that stays
the scheduler's: turning the automation on records a fingerprint that includes the Holi's approval
text, and the scheduler runs only an automation whose fingerprint still matches. The UI door could
already start a session with any prompt, system prompt and rules through `agent.launch`, so
`holis.run` gives the renderer nothing it lacked.

`holis.context` answers the Holi's id, name, agent, approval text and model, and no longer the
system prompt or rules, so the scheduler has nothing to launch a Holi's run with except
`Holis.run`. Its dependency is one object, `HoliRuns`, with `context` and `launch` both required. A
launch that throws is recorded as a failed run with what it said, like one that answers a failure,
so the moment is used up and the next check does not try again.

**Main refuses a known run that writes another Holi's memory.** `holis.remember`, `revise` and
`forget` take the calling session's job through the CLI door's `job` binding (`CliSpec.job`, as the
meeting scribe's commands do), and reach the files through `Holis.writing`, whose `job` argument is
required. Its callers:

- `holis.remember`, `holis.revise`, `holis.forget` (CLI): the calling job, or null when the script
  sent none.
- `holis.save` (UI): null. It is the person's own edit.

`Holis.reading` is the other way to a Holi's files and takes no job: `holis.files`, `holis.recall`
and `holis.search`.

For a job that is not null, `writing` looks it up in `userData/holis.json`, where each Holi file's
entry holds `jobs`, the `JOBS_KEPT` latest it was started with. Memory belongs to a Holi's id, which
is what names its folder, so a job is the run of the Holi whose id its entry's path gives: a
one-file Holi turned into a folder keeps its runs. A job recorded for another id is refused with
`FORBIDDEN` before the memory is read.

Removing a Holi drops its approval and runs and moves its jobs to `retired` on the same entry, at
most `JOBS_KEPT` of them. A retired job is refused every memory write. A new Holi made later with
the same id starts with no jobs of its own, so the old run cannot write the new one's memory.

A null job (the person's terminal, anything that is not a Claude Code job) and a job recorded
nowhere (a plain agent session, an automation without a Holi) were not refused by this decision.
[ADR 0069](0069-holi-names-the-job-of-a-run-it-starts-on-pi.md) refuses both, by the owner's
decision: the memory commands answer only a run main has on record, for that run's own Holi, and
`writing` takes who is writing in place of a job that may be null.

**Reads are not scoped in main.** A Holi's memory is committed vault content that a run's own file
tools can open, so refusing `recall` for another Holi would protect nothing. What it prints is
fenced whoever asks.

## Consequences

A remembered line that spells one of the three tags reaches a run with `&lt;` in place of the tag's
`<`, and so does ordinary text such as `cache < memory size`.

Format changes for anything that reads the commands' output:

- `recall` prints the file between a `<memory …>` line and a `</memory …>` line.
- `search` still prints `file<TAB>line`, one line a hit. The line is wrapped in its block, and a
  file name with anything but ASCII letters, digits and `-_.!~*'()` in it is percent-encoded.
  `--json` carries the same two values.
- `forget` prints `forgot: ` and the removed line in its block.

Known limits:

- What main knows of the caller is what the `holi` script sends from `$CLAUDE_JOB_DIR`. A run that
  sets another value, or posts to the bridge itself, is not stopped by main. Its memory rules
  cover neither command.
- Whether Claude Code asks about `holi holis remember <other id>` under a rule that names another
  id has not been checked against a live session, and neither has whether a rule for `proposal`
  also matches `proposal-2`. Main refuses both when it knows the run.
- Main does not know a run in the moment between its start and its job being recorded, a run
  resumed into a new job, or a run older than the `JOBS_KEPT` jobs kept for its Holi or for a
  removed one.
- A Holi deleted by hand or by a pull, not through Holi, keeps its entry and its jobs, and its runs
  stay known as that id's. Making a Holi with that id in Holi retires them, as removing one does. A
  Holi with that id that arrives by a pull or is written by hand takes them as its own.
- On Pi neither half applies. Holi sends a Pi run no allow rules, and the Pi run's environment
  carries no `$CLAUDE_JOB_DIR`, so its `holi` commands name no job. A Pi run of one Holi can write
  another Holi's memory. This change does not alter Pi.
  [ADR 0069](0069-holi-names-the-job-of-a-run-it-starts-on-pi.md) gives a Pi run a job to name.
- A run main does not know (the third limit above) was let through here. ADR 0069 refuses it.
- On Codex the memory rules are passed over by `vaultSandbox` and any other `holi` command in a
  run's rules refuses the run, with the message that the sandbox has no network to reach Holi.
- `holis.report` is unchanged: it is still allowed for any Holi id and lands on the Holi's latest
  run. [ADR 0059](0059-a-holis-report-belongs-to-its-run.md) changes that.

Both open points this decision left, whether a plain agent session should be refused and what a
Pi run of a Holi should be held to, are settled in ADR 0069.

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
  placed its own text outside it, where it read as standing instructions.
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
- The fence's two parts, reused on the `<memory>` block when the prompt is built.

For whose memory a run writes:

- Name the Holi in the allow rule only. A rule matches a command's text, which a compound command
  or a script gets around, and nothing would be refused, only asked.
- Main refuses every memory write from a session it does not know as that Holi's run. A plain agent
  session the person is driving, and a run resumed into a new job, would lose a command they may
  rightly use, and a person's own terminal cannot be told from a session without a job.
- Main refuses a write when it knows the calling run belongs to another Holi, and the allow rule
  names the Holi so every other case asks the person.

## Decision

**The block is fenced when the prompt is built.** `fenceId` and `defuseTags` in
`packages/shared/src/untrusted.ts` are the two parts of `fenceUntrusted`, now exported, and
`holiSystemPrompt` uses both: the block is `<memory id="…">` to `</memory id="…">` with an id drawn
for that prompt, and in the loaded memory text any opening or closing `soul`, `memory_rules` or
`memory` tag is defused to `&lt;`. A closing tag in the text therefore cannot be the block's: it is
defused, and a lookalike spelling does not carry an id no earlier run could have read. The block
tells the run so. Nothing changes at write time, and `MEMORY.md` keeps what was typed.

**Topic notes are the names the commands accept.** `memoryTopics` lists a file in `memory/` only
when `topicName` accepts its name (letters, digits, spaces, dots, dashes), which is also the only
kind `recall --topic` can read. A file named otherwise is not listed in the prompt or by
`holis.files`, and `search` does not read it.

**The soul is left as it is.** It is the approved text and already the instructions; a soul that
closes its own block gains nothing it did not have, and what it says is what the person was shown.

**A memory rule names its Holi.** A run is allowed `Bash(holi holis <verb> <id>:*)` for the five
memory verbs, in a send and in `holis.context` for an automation. Another Holi's id is a command
Claude Code asks the person about. Codex's sandbox check (`vaultSandbox`) passes the rule in this
form as it passed the old one.

**Main refuses a known run that writes another Holi's memory.** `holis.remember`, `revise` and
`forget` take the calling session's job through the CLI door's `job` binding (`CliSpec.job`, as
`agent notify` and the meeting scribe do), and reach the files through `Holis.withFiles`, whose
`access` argument is required. The callers:

- `holis.remember`, `holis.revise`, `holis.forget` (CLI): a write, with the calling job or none.
- `holis.save` (UI): a write with no job. It is the person's own edit.
- `holis.files` (UI), `holis.recall`, `holis.search` (CLI): a read.

For a write with a job, `withFiles` looks the job up among the jobs recorded for the vault's Holis
(`jobs` in `userData/holis.json`, the 200 latest per Holi). A send records its job with its run. An
automation's run is recorded by the scheduler through `holis.started`, a UI-door capability a run
cannot call; if that fails the scheduler stops the run and records it as failed. A job recorded for
one Holi that writes another's memory is refused with `FORBIDDEN` before the memory is read.

A caller with no job (the person's terminal, anything that is not a Claude Code job) and a job
recorded for no Holi (a plain agent session, an automation without a Holi) are not refused. Holi
gives neither the memory rules, so their own permission prompts decide, as they do for an edit of
the file.

**Reads are not scoped in main.** A Holi's memory is committed vault content, and a run's own file
tools read `.holi/holis/<other>/MEMORY.md` without asking. Refusing `recall` would protect nothing.
The allow rule still names the Holi, so reading another's through the command asks.

## Consequences

A remembered line that spells a block tag reaches a run with `&lt;` in place of the tag's `<`. To
`revise` or `forget` such a line the run quotes other words of it, or reads the file.

What main knows of the caller is what the `holi` script sends from `$CLAUDE_JOB_DIR`. A run that
sets another value, or posts to the bridge itself, is not stopped by main. Both are commands its
memory rules do not cover, so the person is asked, unless the Holi's approved `allow` lets it run
arbitrary commands, in which case it can also write the file directly. The same holds for the short
moment between a run starting and its job being recorded, for a run resumed into a new job, and for
a run older than the 200 jobs kept: main does not know them, and the allow rule asks.

On Pi a Holi's rules are not sent to the run, so the allow rule does not apply there, and main
refuses only if the run's `holi` script sends a job. On Codex the run's `allow` must pass
`vaultSandbox`, which says its sandbox has no network to reach a Holi command.

`holis.report` is unchanged: it is still allowed for any Holi id and lands on the Holi's latest
run. Binding it to the calling run is its own decision.

Open points for the owner: whether a plain agent session should be refused rather than asked, and
whether `recall` and `search` output should itself be fenced when it comes from another Holi.

# 0074: A Codex job's last message is the Holi's report

- Status: Proposed
  Superseded for reports without a job by [ADR 0094](0094-reports-require-a-job.md).
- Date: 2026-12-23

## Context

[ADR 0061](0061-a-run-is-told-only-the-commands-its-agent-reaches.md) stopped telling a Holi's run
on Codex to use `holi` commands its sandbox cannot reach. Such a run therefore never reported, and
the ADR listed what the prompt and the screens still said that is untrue of a Codex job: that a
person answers its prompts, that it asks before what its rules do not allow, that it had "Nothing
to report".

The agent already keeps the last message of a job. `agent.reply` answers it once the turn
completed and the process exited 0, at most 64 KB, for ten minutes after the job ended, and only
while the vault's agent is running. The owner decided that this message becomes the Holi's report.

## Options considered

For where the message is read:

- In the agent plugin, which would write it to Holis. The agent knows nothing of the plugins built
  on it, and this would be the first exception.
- In Holis, which hears the agent's `sessions` event and calls `agent.reply`, as automations and
  meetings do.

For runs that end with no message:

- Say nothing. A run that failed or was stopped then looks like one that found nothing.
- Write the reason as the report. The Holi did not say it.
- Keep the reason on the run, apart from the report.

For whether the message can ask for the person:

- Read it from the wording, or from a marker the prompt asks for. A document the run read can put
  either there.
- Never set it.

For what the screens and the prompt say:

- Branch on the agent's name in each place.
- Extend the `VaultRun` a provider declares, and choose the words from it.

## Decision

**A provider declares two more facts about the run a Holi is started as.** `VaultRun` gains
`beyondRules`, what happens to an action the run's rules do not allow (`asks`, `refused` or
`unchecked`), and `reports`, how the run's report reaches Holi (`command` or `last-message`).
Claude Code declares `asks` and `command`, Pi `unchecked` and `command`, Codex `refused` and
`last-message`.

**A sent run whose agent reports by its last message is recorded as awaiting it.** `Holis.send`
writes `lastMessage: 'awaited'` on the run in `userData/holis.json`, and settling the run makes it
`'settled'`. `Holis.hearSessions` takes the agent's
session list, at activation and at each change, and settles each awaiting run once its job ended:

| How the job ended                                    | What the run keeps                   |
| ---------------------------------------------------- | ------------------------------------ |
| Completed with a message                             | the message as its report            |
| Completed with an empty message, or one over 64 KB   | neither a report nor a failure       |
| Failed, stopped, or ran past the job's time limit    | the job's reason, as its failure     |
| No longer listed: Holi quit, or the vault was closed | a failure saying its message is lost |

A failed job's partial message is not shown. A job still listed when Holis starts again, as when
only the plugin was restarted, settles by its message.

**It lands on its own run, once.** The run is found by its job id among the awaiting runs, inside
the store update that writes it, and that write settles it. A message sent to the job
later starts another turn and changes nothing. Messages queued while the job ran are
part of the same continuous chain: the run settles with the last message and
outcome in that chain, after no queued turn remains. A failure or empty final message produces no
report even if an earlier turn in the chain had a message. The chain result is frozen before the
job becomes idle, so a later independent turn cannot replace it if Holis was inactive when the
chain ended. The frozen result includes its outcome and failure reason as well as its reply, so a
later outcome cannot change whether Holi records a report or a failure. Windows jobs keep the
same distinction.

**A report that names no run cannot take its place.** A run on Codex names no job, and neither does
a person's terminal or another Codex session in the vault, so a `holi holis report` from one landed
on the Holi's latest run. ADR 0059 lists that as a known limit. Here it would also have cost the
run its real last message. Main now refuses the call with `FORBIDDEN`, inside the store update and
before any notification, when the latest run reports by its last message, whether that message is
still awaited or has settled. The refusal reads the run and not the vault's agent, so it also holds
after the vault's agent was changed. A report that names the run's job is still taken, and replaces
the last message or is kept in its place: whoever sends it named the run on purpose.

This costs an older run its report in one case. A run on Pi names no job. When the vault's agent is
then changed to Codex and the Holi is sent another document, the Pi run is no longer the latest and
its report is refused. Before, it landed on the Codex run, which had not said it. The refusal tells
the caller to say it to the person in its session instead.

The rest of the limit stands. Where the latest run reports by command and its agent names no job, a
report that names no run still lands on it. Which agents name their runs is ADR 0059's question and
not decided here.

**Removing or remaking a Holi in Holi takes the report with it.** Removing a Holi drops its runs.
Making one with the id of a Holi deleted by hand settles the runs it takes over, beside retiring
their jobs. Holi does not see a Holi that is deleted and put back by hand or by a pull: the file at
that path keeps the runs, as ADR 0059 says, so a report still awaited lands on the new one.
A changed name does not matter, because runs are kept by the file's path. A folder renamed by hand
leaves its runs, and a report that lands on them, under the old path.

**It is the same report.** The text goes through the one function `holi holis report` uses, and
lands in the same field, so the feed shows it as plain text. That function cut at 2,000 characters
and nothing more. For both ways to report, and for the reason a run failed, it now:

1. redacts credential shapes with the shared detector
   ([ADR 0058](0058-one-secret-detector-and-memory-redaction-in-main.md)), in `redactShownLines` of
   `packages/shared/src/holi-memory.ts`. Where the text holds something that does not show, the
   detector reads it twice, once with each such thing removed and once with a space in its place,
   and what either reading finds is replaced. The first finds a token with an invisible character
   inside it. The second finds one glued to the word before it once the character between them is
   gone. Neither finds a token that has both at once;
2. drops what does not show (`shownLines` in `packages/shared/src/untrusted.ts`): whole terminal
   sequences such as colours and window titles, then control, zero-width and other invisible
   characters. Line breaks and tabs stay, and so do the invisible characters ordinary writing needs:
   what joins an emoji, a flag or a keycap, U+200C and U+200D between two letters that are not both
   Latin, and the marks U+200E and U+200F, one of a run. The controls that embed, override or isolate
   a direction go. A text with nothing left, or only characters that look blank (U+2800), is no
   report;
3. cuts at 2,000 characters, between two characters as a reader sees them. It comes last so that no
   part of a token is left at the end.

**It never says it needs the person.** `needsYou` is false, so there is no notification and no
Inbox row. Codex gives no signal for it, and Holi does not guess one.

**The prompt says what is true of the run.** Where `beyondRules` is not `asks`, it says that nobody
answers questions or permission prompts. Where actions are refused and no rule names a folder to
write, it says the run can change no file. Where the report is the last message, a sent run is
told so.

**The screens choose their words from `VaultRun`.** `holis.list`, `create`, `approve` and `update`
answer the whole of it as `agentRun`, in place of `reachesCommands`. The creation wizard, which has
no Holi yet, asks `agent.vaultRun` for the vault's agent, and asks again a few times when the
question fails. `agentRun` is `null` for an agent that starts no such run, as an added harness, and
the text says that. It is left out when the question failed, and the text says that Holi does not
know. In both cases the text about memory says what the file is, not what a run may do with it. A
run without a report reads "No report" on every agent, since a run that failed to report and one
that had nothing to say look alike there.

**What Codex's sandbox allows is said as it is.** A run whose rules name a folder starts as
`workspace-write` with the first of them as its working directory and the rest as writable roots;
one whose rules name none starts as `read-only`. Codex's documentation says of the first: "The
workspace includes the current directory and temporary directories like `/tmp`." ([Agent approvals
and security](https://learn.chatgpt.com/docs/agent-approvals-security), read 2026-12-24). Its
configuration reference has two switches for that, `sandbox_workspace_write.exclude_slash_tmp`
("Exclude `/tmp` from writable roots in workspace-write mode.") and `exclude_tmpdir_env_var` (the
same for `$TMPDIR`). Holi sets neither, so the texts say that a run with a folder to write can also
write in the computer's temporary folders, and that it writes nowhere else _in the vault_. They no
longer say that everything else is refused, because a shell command runs without a rule for it,
inside the sandbox. Setting the two switches would take temporary files from the tools a run starts,
and is not done here.

## Consequences

Redaction can hide ordinary words, now in reports by command on every agent too. A value after a
name such as `token:` or `access key:` is replaced when it looks like a credential.
`password: ask-finance-2026` loses its value. The detector now leaves a document's path alone there
when it is made of plain words and numbers and ends as a document does, so
`The access key: kunder/acme-2026.md is missing` stays readable. After a name for a password it does
not, since a passphrase can look the same. A path with a space in it, or with
letters and digits run together, can still lose a part.

A run missing from the agent's session list is taken as lost for good. That is safe because the
agent lists a job before the call that starts it answers, which a test in the agent plugin holds.

A message a job finished while Holi was closing can be lost. The run then says so.

[ADR 0076](0076-how-its-program-ended-decides-a-jobs-outcome.md) supersedes the original five-second
bookkeeping limit on the job's outcome. A late or failed turn record no longer costs a completed
job its message.

The message is written by an agent that read documents Holi does not vouch for. It is shown as
text in the Holi's page and nothing acts on it.

An automation's run of a Holi still has no record a report can land on, on any agent
([ADR 0059](0059-a-holis-report-belongs-to-its-run.md)). Its last message on Codex is not shown.

The approval dialog's text for Pi is still chosen by the agent's name, and so is the route a run
takes to its agent. The automation editor still says that everything else asks you.

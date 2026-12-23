# 0074: A Codex job's last message is the Holi's report

- Status: Proposed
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
writes `awaitsReport` on the run in `userData/holis.json`. `Holis.hearSessions` takes the agent's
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
the store update that writes it, and that write clears `awaitsReport`. A message sent to the job
later starts another turn and changes nothing. A message queued while the job ran is part of it:
the run settles after the turn that message starts.

**A Holi that is gone gets nothing.** Removing a Holi drops its runs. Making one with the id of a
Holi deleted by hand clears `awaitsReport` on the runs it takes over, beside retiring their jobs.
A changed name does not matter, because runs are kept by the file's path. A folder renamed by hand
leaves its runs, and a report that lands on them, under the old path.

**It is the same report.** The text goes through the one function `holi holis report` uses, and
lands in the same field, so the feed shows it as plain text. That function cut at 2,000 characters
and nothing more. It now also drops control characters other than line breaks and tabs and redacts
credential shapes with the shared detector
([ADR 0058](0058-one-secret-detector-and-memory-redaction-in-main.md)), for both ways to report.

**It never says it needs the person.** `needsYou` is false, so there is no notification and no
Inbox row. Codex gives no signal for it, and Holi does not guess one.

**The prompt says what is true of the run.** Where `beyondRules` is not `asks`, it says that nobody
answers questions or permission prompts. Where actions are refused and no rule names a folder to
write, it says the run can change no file. Where the report is the last message, a sent run is
told so.

**The screens choose their words from `VaultRun`.** `holis.list`, `create`, `approve` and `update`
answer the whole of it as `agentRun`, in place of `reachesCommands`. The creation wizard, which has
no Holi yet, asks `agent.vaultRun` for the vault's agent. When there is no answer, the text says
that Holi does not know. A run without a report reads "No report" on every agent, since a run that
failed to report and one that had nothing to say look alike there.

## Consequences

A message a job finished while Holi was closing can be lost. The run then says so.

A job whose turn completed, but whose bookkeeping in the vault (the commit and the turn record) took
more than the five seconds the agent allows it, is a failed job. Its message is not shown, and the
run gives the agent's reason.

The message is written by an agent that read documents Holi does not vouch for. It is shown as
text in the Holi's page and nothing acts on it.

An automation's run of a Holi still has no record a report can land on, on any agent
([ADR 0059](0059-a-holis-report-belongs-to-its-run.md)). Its last message on Codex is not shown.

The approval dialog's text for Pi is still chosen by the agent's name, and so is the route a run
takes to its agent. The automation editor still says that everything else asks you.

# 0059: A Holi's report belongs to the run that made it

- Status: Proposed
- Date: 2026-12-22

## Context

A run a person started by sending a document to a Holi says what came of it with
`holi holis report <id> "…"`. Main kept that text on the Holi's latest run and, with
`--needs-you`, raised a notification and an Inbox row in the Holi's name.

[ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md) bound a Holi's memory writes to its own
runs and left `holis.report` as it was. Two things followed:

- With two runs of one Holi going, the first run's report landed on the second run's record, and
  the second run's report then replaced it. The first run showed no report at all.
- Any session in the vault, and a person's terminal, could report for any Holi id and raise a
  notification in its name. The allow rule a run was given, `Bash(holi holis report:*)`, named no
  Holi either.

## Options considered

For a report from a session that is not that Holi's run:

- Accept it and mark it as not from a run. The Inbox row and the notification would still carry
  the Holi's name, which is the thing to stop, and every reader of a run's report would need to
  know about the mark.
- Refuse it in main with a reason the caller can read.

For how main knows the run:

- A token handed to each run in its prompt, to give back with the report. A second binding beside
  the one memory writes use, and a secret in a prompt.
- The calling session's job, as ADR 0049 uses for memory: the CLI door's `job` binding, looked up
  in the jobs Holis recorded when it started each run.

For a call that names no job:

- Refuse it everywhere. A run on Pi names no job, so no Holi on Pi could report at all.
- Accept it everywhere. Nothing would be bound on Claude Code either, where a plain session only
  has to be one.
- Refuse it where the vault's agent is Claude Code, whose runs always name their job, and leave it
  as it was elsewhere.

## Decision

**`holis.report` takes the calling session's job** through `CliSpec.job`, as `holis.remember`,
`revise` and `forget` do. `Holis.report` has a required `job` argument and one caller, the CLI
capability, which passes the job the script sent or null.

**One lookup answers whose run a job is.** `callerOf` in `holis/main/holis.ts` reads
`userData/holis.json` and answers the Holi ids whose `jobs` hold the job and whether any entry's
`retired` holds it. `Holis.writing` and `Holis.report` both decide from it.

**A report is taken only from a run of the Holi it names.** For a job that is not null, main
refuses with `FORBIDDEN`, before anything is written or shown:

- a job retired with its Holi, so a run of a removed Holi cannot report for a new one made with
  the same id;
- a job recorded for another Holi;
- a job recorded for no Holi: a plain agent session, an automation without a Holi, or a run older
  than the `JOBS_KEPT` jobs kept.

This is stricter than a memory write, which lets an unknown job through. A memory write from a
plain session is a person's own edit by another route; a report in a Holi's name from a session
that is not the Holi is not.

**The report lands on that run's own record.** Main finds the run whose `jobId` is the calling
job, not the latest. Two runs each keep their own report and both stay in the Holi's history.

**A run the history does not hold reports nothing.** A Holi's page keeps its latest `RUNS_KEPT`
sent runs, and an automation's run of a Holi is never among them. Such a job is known as the
Holi's but has no record to carry a report, so main answers `UNAVAILABLE` and raises no
notification.

**A call that names no job is refused when the vault's agent is Claude Code.** Elsewhere it is
taken as before and lands on the latest run. A person therefore no longer reports by hand from a
terminal in a Claude Code vault.

**The report rule names its Holi.** A sent run on Claude Code or Codex is given
`Bash(holi holis report <id>:*)`, which `isHoliRunRule` already recognised.

## Consequences

A report can fail where it did not before. The run is told why, and `FORBIDDEN` and `UNAVAILABLE`
both tell it to say so to the person in its own session and not to retry.

Known limits, the first three shared with ADR 0049:

- What main knows of the caller is what the `holi` script sends from `$CLAUDE_JOB_DIR`. A session
  that sets another run's value, posts to the bridge itself, or passes `--job` where the script
  sent none, is not stopped by main.
- Main does not know a run in the moment between its start and its job being recorded, or a run
  resumed into a new job. Their reports are refused.
- A Holi deleted by hand or by a pull keeps its entry; a Holi with that id arriving the same way
  takes its jobs and its runs, and an old run can report on its own old record.
- On Pi, and on any agent other than Claude Code and Codex, a run names no job. Its report is
  taken unbound and lands on the Holi's latest run, and a second run's report still replaces a
  first run's there. Any session without a job can report in a Holi's name in such a vault.
- On Codex a run cannot reach `holi` at all, because its sandbox has no network. This decision
  changes nothing there. A Codex run that could reach it would name no job and report unbound,
  as on Pi.

Open points for the owner: whether a Pi run should be given a job to name, which would bind both
its memory writes and its reports, and whether an automation's run of a Holi should have a record
a report can land on.

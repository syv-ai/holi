# 0059: A Holi's report belongs to the run that made it

- Status: Proposed
  For folder moves see [ADR 0101](0101-holi-history-follows-folder-conversion.md).
  Superseded for authorization by [ADR 0100](0100-a-job-id-is-not-report-authority.md).
  Superseded for reports without a job by [ADR 0094](0094-reports-require-a-job.md).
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

**One lookup answers whose run a job is.** `callerOf` in `holis/main/holis.ts` takes the vault's
entries in `userData/holis.json` and answers the Holi ids whose `jobs` hold the job and whether
any entry's `retired` holds it. `Holis.writing` and `Holis.report` both decide from it.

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

**Main decides and writes in one update of the store.** Whose run the job is, which record it
has and the write of the report all read the same state inside `store.update`. A Holi removed
while a report waits for the store is refused and raises no notification, and a run that started
meanwhile stays in the history.

**A run the history does not hold reports nothing.** A Holi's page keeps its latest `RUNS_KEPT`
sent runs, and an automation's run of a Holi is never among them. Such a job is known as the
Holi's but has no record to carry a report, so main answers `UNAVAILABLE` and raises no
notification.

**A call that names no job is refused when the vault's agent is Claude Code.** Elsewhere it is
taken as before and lands on the latest run. Main reads the vault's agent when the report
arrives, not the agent the run started on: after a vault moves from Pi to Claude Code, a Pi run
still going is refused, and after the opposite move a call that names no job is taken.

A person at a terminal outside any session can still report by typing `--job <run id>`, which
the CLI door takes where the script sent no job. That call is held to the rules above like any
other: the job has to be a run of the Holi it names.

**The report rule names its Holi and has one definition.** A sent run on Claude Code or Codex is
given `Bash(holi holis report <id>:*)`. `holiReportRule` in `packages/shared/src/holi.ts` builds
it beside `holiMemoryRules`, and `isHoliRunRule` recognises a rule by building those rules for
the id it names and comparing, so the rule Holis gives and the rule `vaultSandbox` passes over on
Codex cannot drift apart. `isHoliRunRule` also still passes `Bash(holi holis report:*)`, the rule
without an id that it recognised before.

## Consequences

A report can fail where it did not before. The run is told why, and `FORBIDDEN` and `UNAVAILABLE`
both tell it to say so to the person in its own session and not to retry.

Known limits, the first three shared with ADR 0049:

- What main knows of the caller is what the `holi` script sends from `$CLAUDE_JOB_DIR`. A session
  that sets another run's value, posts to the bridge itself, or passes `--job` where the script
  sent none, is not stopped by main.
- Main does not know a run in the moment between its start and its job being recorded, or a run
  resumed into a new job. Their reports are refused.
- A Holi deleted by hand or by a pull keeps its entry, which is kept under the file's path. A
  Holi arriving the same way at that path takes its jobs and its runs, and an old run can report
  on its own old record.
- Jobs are matched by the Holi's id and runs are read by its path. When a one-file Holi
  `.holi/holis/solo.yaml` becomes the folder `.holi/holis/solo/holi.yaml`, an old run is still known as the Holi's and
  keeps writing its memory, but its record stays under the old path, so its report is answered
  `UNAVAILABLE`.
- A run recorded before Holis kept a Holi's jobs, which came with ADR 0049, has a record but no
  job in `jobs`. Its report is refused with `FORBIDDEN` as a job recorded for no Holi.
- The Inbox reads a Holi's latest five runs (`holiAsksAtom` in `holis/renderer/state.ts`) and the
  history keeps `RUNS_KEPT`. A `--needs-you` report on a run older than those five is kept on its
  record and raises the notification, but gets no Inbox row.
- On Pi, and on any agent other than Claude Code and Codex, a run names no job. Its report is
  taken unbound and lands on the Holi's latest run, and a second run's report still replaces a
  first run's there. Any session without a job can report in a Holi's name in such a vault.
  [ADR 0069](0069-holi-names-the-job-of-a-run-it-starts-on-pi.md) gives a Pi run a job to name and
  refuses a report that names none in a Pi vault too.
- On Codex a run cannot reach `holi` at all, because its sandbox has no network. This decision
  changes nothing there. [ADR 0074](0074-a-codex-jobs-last-message-is-the-holis-report.md) takes its
  last message as the report instead, and refuses a report that names no run when the Holi's latest
  run is such a one.

Open point for the owner: whether an automation's run of a Holi should have a record a report can
land on. Whether a Pi run should be given a job to name is settled in ADR 0069.

# 0094: Reports by command require a job

- Status: Accepted
- Date: 2026-12-27

## Context

[ADR 0059](0059-a-holis-report-belongs-to-its-run.md) let a report without a job land
on the latest send when the selected agent could not name a job. Changing agents could
therefore let an unrelated session replace an earlier agent's report and ask for the
person in the Holi's name.

## Options considered

- Check the current agent or the latest run. Neither identifies the caller's send.
- Require a job on every report by command. Claude Code and
  [Pi](0069-holi-names-the-job-of-a-run-it-starts-on-pi.md) supply one, and
  [Codex](0074-a-codex-jobs-last-message-is-the-holis-report.md) reports by its last
  message.

## Decision

Supersede the no-job exception in those decisions. Refuse a report without a job
regardless of agent. Keep the existing ownership and history checks for a supplied job.

## Consequences

A caller without a job cannot report by command or raise a notification. Changing
agents no longer changes that rule. A job id selects a run; it is not proof of the
caller's identity.

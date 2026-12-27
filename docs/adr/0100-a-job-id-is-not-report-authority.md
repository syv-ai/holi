# 0100: A job id is not report authority

- Status: Accepted
- Date: 2026-12-27

## Context

Holis and agent session listings expose job ids. Under
[ADR 0059](0059-a-holis-report-belongs-to-its-run.md) and
[ADR 0094](0094-reports-require-a-job.md), a caller could copy one and report in the
run's name, including a request for the person's attention.

## Options considered

- Remove the job flag. Callers still control the environment and bridge request.
- Hide job ids. Other commands need them.
- Give each command-reporting send a credential outside the prompt and arguments.

## Decision

Supersede the explicit-job exception in ADR 0059. Keep ADR 0094's job requirement. For a
document send reporting by command, main generates 32 random bytes. Pi receives the
credential in its environment. Claude Code receives it through a private, temporary
settings file together with the run's permission rules. Neither changes shared vault
settings.

The CLI sends the credential in a header for the report command only. Main checks its
SHA-256 digest alongside the vault, Holi and retained job in the store update that
records the report. Only the digest is stored with the history, separate from public
summaries. Codex settles from the last message without a credential.

## Consequences

A public id or another send's credential cannot authorize a report or notification. A
run started without a credential cannot be upgraded by id; send the document again. A
restart can still verify a retained run's credential. Memory commands are unchanged.

This proves possession, not process identity. A run and its child processes can use its
credential. It does not isolate processes that can read each other's private files or
environments.

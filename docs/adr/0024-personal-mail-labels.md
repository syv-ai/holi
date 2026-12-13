# 0024: Personal mail labels

- Status: Accepted
- Date: 2026-12-13

## Context

Gmail threads need local personal classifications that survive restarts without
changing Gmail labels. Classification can be manual or suggested by an approved
agent, while tasks and projections consume the same state. Account relinking and
stale asynchronous suggestions must not write into a newer account or overwrite
a person's decision.

## Options considered

- Store classifications in Gmail, coupling private Holi workflow to provider
  state and requiring remote writes.
- Keep state in the Gmail cache, which is disposable and rebuilt.
- Persist an account-connection-scoped local annotation store, with optimistic
  revisions and explicit manual overrides.

## Decision

Personal labels live in an atomic user-data store keyed by the Google connection
id, outside the disposable Gmail cache. The six stable labels default to enabled
for manual use; automatic classification is off until explicitly enabled for a
named provider. Changes use revisions. Manual positive and negative overrides
survive suggestions and restarts. Disabling a label prevents new suggestions but
does not erase existing annotations. Completing a thread clears only reply,
action and decision labels.

Future automatic classification is bounded to Gmail candidate pages, checks all
annotated thread ids across those pages, and is fenced by connection id and the
captured annotation revision. It is not a continuous history backfill. Thread
annotations can project into local tasks; this is a local projection, not a Gmail
mutation. See [Google](../features/google.md) and [Tasks](../features/tasks.md).

## Consequences

The store refuses malformed state rather than replacing it, serializes writes,
and uses atomic rename. Account removal must purge its connection-scoped records.
UI metadata is resolved from trusted Gmail data in main rather than accepted from
the renderer. Suggestions cannot defeat a person's explicit decision, and a stale
revision has no effect.

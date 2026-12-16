# 0031: Personal mail labels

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
for manual use; automatic classification is off until explicitly enabled. Enabling
it gives general consent to whichever agent is selected in vault settings, not
consent tied to a named provider. Changes use revisions. Manual positive and negative overrides
survive suggestions and restarts. Disabling a label prevents new manual additions
and suggestions but does not erase existing annotations; zero enabled labels is
valid. Suggestions replace nonmanual labels, avoiding stale informational guesses.
Completing a thread clears only reply, action and decision labels and records
negative overrides for all three, so an automatic suggestion cannot reopen it.

Automatic classification follows new Gmail history additions after an enablement
baseline, not a continuous history backfill. Persistent attempts are claimed before
launch; batches, prompt size, output size and run frequency are bounded. The selected
provider is captured per run, so a change fences the running result but does not
revoke consent; later eligible arrivals use the new provider. It runs through the
generic agent capabilities:
Claude's tools-disabled print job, Pi's tools-disabled RPC run, or Codex's empty-scope
job. Codex's sandbox restricts writes, not disk reads. Native permissions stay intact;
unconfirmed cleanup pauses further runs for that activation.

Account binding, preferences, provider and captured annotation revisions fence
results. Store guards run within the serialized mutation, after asynchronous reads
and immediately before atomic rename; a pre-RPC check alone cannot protect queued
writes. Subscriber failures do not turn an already committed save into a failed
mutation. Maps treat prototype-named keys as ordinary data.

Actionable annotations project into one owned private task per thread, preserving
user edits and leaving shared or unowned files alone. Completion records durable
negative choices. An independent account-scoped **Sync actionable mail to board**
setting defaults to on. Turning it off pauses task creation, updates, deletion and
completion-driven label clearing, retaining tasks and labels even on unlink.
Reenabling reconciles existing state without duplicates. Projection guards recheck
the setting inside queued mutations after reads and immediately before mutation;
the serialized annotation coordinator also refuses completion while paused. This
does not change classification consent or explicit **Link to task**. Version-1
preferences without the field read as sync-on; legacy named-provider approval is
discarded while the saved automatic/general opt-in and revision survive.
Unlinking retains annotations, while permanent removal purges
annotations and classifier state. See [Google](../features/google.md) and
[Tasks](../features/tasks.md).

## Consequences

The store refuses malformed state rather than replacing it, serializes writes,
and uses atomic rename. Account removal must purge its connection-scoped records.
UI metadata is resolved from trusted Gmail data in main rather than accepted from
the renderer. Suggestions cannot defeat a person's explicit decision, and a stale
revision has no effect.

# 0098: Machine approvals and delivery of waiting events

- Status: Accepted
- Date: 2026-12-27

## Context

Copying a public review fingerprint into local state could grant approval. Separately,
a five-minute clock could take every start before a waiting event had a turn.

## Options considered

Hiding the hash from the CLI would not prevent recomputing it. Storing all state in
credential storage would put ordinary history there too. Giving events priority could
starve the clock. Expiring old batches would silently drop work.

## Decision

Protect a random machine key with system credential storage. Authenticate the plugin,
vault remote, path and approval fingerprint together with HMAC-SHA256. Keep the opaque
approval string separate from history. Review the complete parsed schedule when turning
it on, including its label and clock, without changing which edits require reapproval.

A clock start takes the events waiting at dispatch, even during the batching delay.
Show the count without a cap. Acknowledge only what went to a started run and record
progress for the task and calendar sources it received alongside its history. This
supersedes separate clock dispatch in
[ADR 0057](0057-one-rule-holds-an-automations-starts-apart.md) and empty-check writes in
[ADR 0062](0062-what-comes-once-waits-for-its-start.md).

## Consequences

Existing approvals must be given again once. Without a usable key no approval matches.
This prevents inventing an approval by editing JSON, not replay of a valid one for the
same definition or code with access to the credential service. A refused start keeps
its events. File and mail batches remain in memory, not in the vault.

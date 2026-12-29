# 0115: Provider sync lifetimes

- Status: Accepted
- Date: 2026-12-29

## Context

An account can serve several vaults and services. A response can arrive after a plugin
stops or after the user selects different folders. Advancing a cursor independently of
its snapshot would skip data on restart.

## Options considered

- Let each adapter own storage and cancellation, duplicating lifecycle rules.
- Cache by account only, mixing independent selections across vaults.
- Let the host scope and commit snapshots while adapters interpret opaque cursors.

## Decision

The host keeps encrypted machine-local sync state per vault, service, provider and
account. A binding retains its storage identity until unlink or removal. Changing
resources rotates the selection ID, hiding the previous snapshot and cursor without
losing queued work. Refresh requires the observed selection ID. Unlink and removal
retire the identity even if interrupted before cache deletion.

Refresh runs on demand. Callers share one request per binding. Cancelling the last
caller aborts it. Revocation, grant replacement and plugin shutdown cancel affected
work; handlers receive an abort signal and late results are discarded. Adapters must
stop their own transports when signalled. No periodic worker runs in the host.

## Consequences

The adapter receives the last committed snapshot and cursor. An expired cursor allows
one retry from scratch. Only a successful complete snapshot replaces both atomically.
An interrupted request resumes from the previous checkpoint. Pending JSON operations
are written separately through the same serial queue; adapters own reconciliation,
not automatic replay. Neither credentials nor process handles belong in these values.
See [the registry decision](0114-host-owned-provider-account-registry.md).

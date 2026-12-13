# 0022: Default-branch sync safety

- Status: Accepted
- Date: 2026-12-13

## Context

Managed autosave and publication on an arbitrary checked-out branch can commit or
publish agent-created feature history without an explicit request. A default branch
may also change remotely, while local dirt or feature-only commits make a switch
unsafe.

## Options considered

- Continue following the current checkout: simple, but silently publishes feature
  history and can follow a stale upstream.
- Automatically merge feature history into the default: risks losing work and
  violates the clean-tree and no-rebase sync model.
- Restrict managed sync to verified default-branch state and refuse uncertain or
  unsafe transitions.

## Decision

Managed commits, pulls and pushes require a verified default branch and a valid
operation state. Cold migration may only occur when local state is safe and the
checkout's history is already represented by the remote default. Otherwise preserve
all local work and pause sync; do not stash, reset, merge feature history or force
publish. Network publication targets a captured default-branch object ID and explicit
ref. Refresh authority on admission and network sync; do not treat cached metadata as
authority to migrate.

## Consequences

A feature checkout remains usable but Holi-managed sync pauses rather than publishing
its history. Dirty, detached, conflicting, unknown-default and unsafe-destination
states need deliberate recovery. Local branch refs remain available. This policy
preserves the filesystem and Git history as source of truth and does not add a locking
framework for races with external Git processes. See [vaults and sync](../features/vaults-sync.md)
and [architecture](../architecture.md#4-the-vault).

# 0118: Read-only foreground refresh for Proton

- Status: Accepted
- Date: 2026-12-30

## Context

The approved Proton CLI has no Mail history cursor for Holi to consume. A read also
checks CLI compatibility and profile identity. Local measurements of proton-cli 5.11.0
in an isolated unsigned profile were 10–80 ms per startup. This does not measure live
network or decryption time. A thread page needs two service commands and their checks,
before any open-thread detail read.

## Options considered

- Refresh only on explicit navigation, leaving a visible view stale indefinitely.
- Mirror entire accounts in a persistent worker, needing incremental cursors or full
  scans and a new local copy of decrypted data.
- Reread foreground view scopes at a conservative interval, keeping successful results
  in the view only.

## Decision

Use bounded foreground reads with a minimum 60-second automatic refresh interval.
Mail starts from the first page; Calendar has a per-round page budget. Do not poll
Contacts, persist snapshots, or replay writes. An incomplete read is a failure, not
proof of deletion. Stop refresh when the view is hidden or the binding is withdrawn.

A confirmed session failure revokes only the grant revision observed by the failing
command. Reapproval uses a new, verified profile. For the same Proton identity, rotate
binding IDs to invalidate old work but migrate exact selected binding references in
the same atomic registry replacement. Different identities do not inherit selections.

## Consequences

Foreground views converge without a background sync database. Freshness depends on
visibility, CLI costs, scope size and backoff. Offline content does not survive closing
the view or restarting Holi. See [Proton freshness and recovery](../features/proton-cli.md#freshness-and-recovery).

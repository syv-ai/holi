# 0119: Keep an unresolved Proton send out of replay

- Status: Accepted
- Date: 2026-12-30

## Context

Proton CLI 5.11.0 constructs an outgoing message and a temporary remote draft. It
cannot condition delivery on a reviewed saved revision or recover the outcome of an
interrupted dispatch. Retrying on a missing response can send two messages.

## Options considered

- Retry failed commands or infer delivery from a missing Drafts or Sent result.
- Rely on disabling the Send button until the user closes the view.
- Persist an attempt before dispatch, remove it only on a matching receipt, and leave
  unresolved sends for explicit verification outside Holi.

## Decision

Keep saved-draft sends in Proton Mail. For Compose and Reply, pin the reply target and
validate the pinned CLI's envelope against the exact sender, subject and recipient groups
before invoking the live command. Explicit consent still applies. Before dispatch, store
only a digest of the request in the encrypted pending-work store, under the exact Mail
binding. Reapproval of the same account rotates the binding ID but retains the storage
lineage. It does not carry pending work to another account. Holi refuses an identical
unresolved request; it never replays it or infers delivery from a read.

## Consequences

A process interruption can leave an unresolved marker even if the command never reached
Proton. The user must verify and recover in Proton Mail, not resubmit from Holi. This is
not an exactly-once guarantee: the CLI does not offer a conditional dispatch or a durable
provider idempotency key. See [Proton](../features/proton-cli.md#mail).

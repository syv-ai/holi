# 0116: Desktop provider views

- Status: Accepted
- Date: 2026-12-29

## Context

A vault can expose mail and calendar independently of Google. Registration order
and a thread or event ID alone cannot identify the account a task came from.

## Options considered

- Leave both destinations in Google, requiring it even when another service runs.
- Reduce every provider to the common operations, losing existing invitations,
  attachment actions and scheduled-send recovery.
- Give the shared desktop shell ownership of service selection and navigation,
  with optional provider contributions for richer interactions.

## Decision

The built-in communications plugin owns one Mail and one Calendar destination.
The host lists available bindings and checks operations through the same provider
registry used by other consumers. The renderer catalogue can supply a richer
surface and guarded navigation for a particular provider. Without a contribution,
the portable controls use only advertised operations and calendar permissions.
The account that issued a task source must still be bound when the user opens it.

## Consequences

Providers need no renderer to participate. The desktop can keep Google-specific
workflows without importing Google in the shared plugin. A disconnected provider
can contribute recovery for existing work, not new service operations. Removing
all providers removes both destinations. Connection setup and credentials remain
outside the shared renderer. See [ADR 0113](0113-guarded-provider-operations.md).

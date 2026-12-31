# 0014: Mail state and send consent

- Status: Accepted; what it says of main's part in an agent's send is superseded by
  [ADR 0083](0083-an-agents-send-waits-for-the-question.md)
- Date: 2026-12-10

## Context

This record captures the existing implementation on the date above.

Gmail changes can be initiated locally while remote state remains authoritative.
Sending mail has an external, irreversible effect, and a thread's recipients
may include people beyond the sender's intended audience. Account relinking can
also leave asynchronous work from an old account in flight.

## Options considered

- Refetch after every Gmail mutation. This delays visible updates and still
  requires handling stale results.
- Optimistically patch local state and reconcile from the provider, with
  account-generation fencing.
- Default replies to every thread recipient for convenience, or default to the
  sender and make expanding the audience explicit.

## Decision

Gmail mutations optimistically patch affected local state and refetch where
provider state is needed to reconcile. Async results are fenced by account
generation so work from a previous account cannot update the newly linked
account's state. A thread reply defaults to the sender only, not reply-all.

Consent is specific to the send path. A person using the UI activates its send
action directly. For Claude Code, the seeded `google-send-gate.mjs` provider
`PreToolUse` hook asks before sends, replies and other outward actions; its
permission rules do not make those verbs always allowed. The capability itself
calls the data layer without a separate main-process confirmation mechanism.
The provider's permission surface, not a fictional capability confirmation
interface, owns that agent prompt.

## Consequences

The interface remains responsive while provider state can correct optimistic
state. Generation fencing is required anywhere account-scoped asynchronous
work can outlive a relink. Reply-all is an explicit choice rather than an
implicit expansion of the audience. Each sending path preserves the consent
appropriate to that interaction. Agent-side prompting depends on the provider's
permission configuration and installed hook; it is not an independent authorization
guarantee of the Gmail data interface. See [Google](../features/google.md),
`apps/desktop/src/plugins/google/main/seed.ts`, and
`apps/desktop/src/plugins/agent/main/claude/vault/shipped/.claude/hooks/google-send-gate.mjs`.

Main's part in an agent's send is superseded by
[ADR 0083](0083-an-agents-send-waits-for-the-question.md): main refuses the send while the hook is not
in place. Who asks the person is unchanged.

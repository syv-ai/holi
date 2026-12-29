# 0113: Guarded provider operations

- Status: Accepted
- Date: 2026-12-29

## Context

The shared [resource records](0112-provider-neutral-plugin-resources.md) describe data,
not permissions. Two accounts from the same provider may allow different operations.
Exposing raw adapters would let callers bypass permission checks.

## Options considered

- Keep exposing provider adapters and expect every caller to respect optional methods.
- Add separate permission checks to each operation while retaining the raw adapters.
- Register one typed operation map per service kind and expose only account listings,
  supported operation names and guarded execution.

## Decision

Each provider registration belongs to one vault activation, plugin owner and service
kind and account. The plugin ID supplies the provider identity. The account’s
optional operation handlers determine supported capabilities. The host exposes service
descriptors and typed execution only. Execution validates the live registration and
account and returns a structured `unsupported` result without invoking an absent handler.
Request types carry operation-specific data but not duplicate vault, provider or account
scope. Mail, calendar and contacts are independent service kinds; pagination remains in
list results. The activation guard and disposer make deactivation and withdrawal revoke
access. To change grants, withdraw the registration and register the new handlers.

## Consequences

Callers cannot obtain raw adapters from `PluginCtx` and do not need a second permission
model: account presence and available handlers are the grants. Mail-only providers can
omit labels, calendar providers can be read-only, and contacts do not require either.
Registration owners remain isolated, including across vaults. Providers still map
transport results and errors to the shared portable records. See
[architecture](../architecture.md#plugins).

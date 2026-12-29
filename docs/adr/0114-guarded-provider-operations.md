# 0114: Guarded provider operations

- Status: Accepted
- Date: 2026-12-29

## Context

The provider contracts in [ADR 0113](0113-mail-and-calendar-provider-contracts.md)
represented unsupported operations as absent adapter methods, but the host exposed the
raw adapters. This let plugin callers bypass host checks and made the registration
interface carry the adapter's entire surface. Contacts also need an independent service
kind alongside mail and calendar.

## Options considered

- Keep exposing provider adapters and expect every caller to respect optional methods.
- Add separate permission checks to each operation while retaining the raw adapters.
- Register one typed operation map per service kind and expose only account listings,
  supported operation names and guarded execution.

## Decision

Each provider registration belongs to one vault activation, plugin owner and service
kind. Its account listing determines the accounts exposed by that registration, and its
optional operation handlers determine supported capabilities. The host exposes service
descriptors and typed execution only. Execution validates the live registration and
account and returns a structured `unsupported` result without invoking an absent handler.
Request types carry operation-specific data but not duplicate vault, provider or account
scope. Mail, calendar and contacts are independent service kinds; pagination remains in
list results. The activation guard and disposer make deactivation and withdrawal revoke
old handles.

## Consequences

Callers cannot obtain raw adapters from `PluginCtx` and do not need a second permission
model: account presence and available handlers are the grants. Mail-only providers can
omit labels, calendar providers can be read-only, and contacts do not require either.
Registration owners remain isolated, including across vaults. Providers still map
transport results and errors to the shared portable records. See
[architecture](../architecture.md#plugins).

# 0113: Mail and calendar provider contracts

- Status: Superseded by [ADR 0114](0114-guarded-provider-operations.md)
- Date: 2026-12-29

## Context

Provider-neutral resource records do not describe which operations an account supports,
how callers page through results, or how unavailable operations are reported. A bundled
suite assumption would prevent mail-only accounts and read-only calendars from being
represented accurately.

## Options considered

- Expose provider-specific APIs and require consumers to understand each provider.
- Require every provider to implement every mail and calendar operation, even where an
  account lacks permission or a provider has no equivalent.
- Define separate portable mail and calendar contracts with explicit permissions,
  pagination and operation errors, while keeping optional operations optional.

## Decision

`@holi/shared` defines separate `MailProviderService` and `CalendarProviderService`
contracts. Both expose accounts with account-scoped permissions and use structured
results for supported operations. List operations return cursor pages. Mail labels and
write operations are optional; calendar mutations are optional. An adapter reports
unsupported operations with the `unsupported` error rather than simulating success.
These are contracts only: provider adapters retain transport and credentials, and no
Google credential or account migration is implied.

## Consequences

Consumers can discover mail and calendar independently and check permissions for each
account. A mail-only account does not need calendar support; read-only calendar access
is expressible without mutation methods; providers without labels need not invent them.
The main plugin API registers providers per vault activation and returns a disposer;
provider listing is scoped to the calling vault, so withdrawal by one plugin does not
remove another plugin's services. Consumers still own permission checks and must handle
optional operations as unavailable. See
[architecture](../architecture.md#plugins).

# 0112: Provider-neutral plugin resources

- Status: Accepted
- Date: 2026-12-29

## Context

Plugins need to represent mail, calendar and contact data without making the
plugin seam depend on one provider. Resource identifiers can repeat across
accounts, and calendar values must retain time-zone, all-day and recurrence
semantics. Provider transports and credentials do not belong in the shared
model.

## Options considered

- Keep each provider's types as the plugin-facing contract, which couples
  consumers to a provider and its payloads.
- Use unscoped remote identifiers, which permits collisions when accounts
  contain identical IDs.
- Define portable resource records in browser-safe shared code, with explicit
  vault, provider and account scope and parent-relative identity where needed.

## Decision

`@holi/shared` defines provider-neutral records for accounts, mail folders,
labels, threads, messages, drafts, attachments, calendars, event occurrences
and contacts. Resources carry vault, provider and account scope; child resources
can carry a parent ID. Folder membership and labels are separate. Timed event
instants retain an IANA zone, all-day events retain date-only bounds, and
recurring instances can retain their recurrence identity and original start.
The main plugin API re-exports these types. Provider adapters remain responsible
for mapping their own data; the model contains neither transport payloads nor
credentials.

## Consequences

Different providers can implement the same plugin-facing contract without
importing one another. Consumers must preserve resource scope when storing or
comparing IDs. Provider-specific richness not represented by these records
remains in its adapter, and migrations of existing provider state are separate
work. See [architecture](../architecture.md#plugins).

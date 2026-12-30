# 0117: Proton calendar reads

- Status: Accepted
- Date: 2026-12-30

## Context

Proton calendar must implement the provider-neutral calendar contract without depending
on Google. The CLI is the only supported transport, and its paged occurrence listing
must preserve identity for later guarded writes.

## Options considered

- Fetch calendar data through Google or a separate remote integration.
- Expose the CLI's calendar payloads directly to consumers.
- Register calendar reads independently against the exact host-owned calendar binding,
  mapping bounded CLI results into shared resource records.

## Decision

The Proton plugin uses the same fixed-version, profile-verified subprocess runner for
mail and calendar while retaining their separate service commands and registration
lifetimes. Calendar listings use `calendar settings calendars list --limit=0` and
`calendar events list` with an explicit calendar, date bounds, UTC zone, positive limit
and zero-based page. CLI skipped-event metadata is treated as an incomplete read, not a
complete page. Writable access follows the CLI's calendar kind and access rules: personal
calendars and shared editor calendars are writable.

An occurrence is keyed by its master `event_id` and the CLI's original occurrence value,
not its moved `id`, stored ID or actual start. Revisions hash normalized shared event
content so a list result and a detail result can represent the same reviewed data. A
future mutation guard must retain and compare the raw master `event_id`, stored `id` and
`stored_id`, calendar ID, original occurrence, and signature data from a detail read;
these transport fields do not expand the shared record.

## Consequences

Calendar registration can be withdrawn or refreshed without coupling its permission to
mail registration, while both still use the same verified account identity. Calendar
reads do not require Google and do not register writes. Changes to proton-cli's page
metadata, occurrence reference grammar or permission rules require compatibility review.
See [Proton](../features/proton-cli.md) and [architecture](../architecture.md#plugins).

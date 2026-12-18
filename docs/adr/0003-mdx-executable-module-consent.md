# 0003: Require purpose-specific approval for MDX executable modules

- Status: Accepted
- Date: 2026-12-08

## Context

MDX resource grants were created for diagnostics that fetched external module text as data.
An external ESM preview would execute those modules, a materially broader purpose. Reusing
those grants would turn an earlier data-only decision into executable-code consent.

## Options considered

- Keep the existing purpose and reinterpret its grants, which silently broadens prior consent.
- Add a second store or resolver, which duplicates ownership, persistence and revocation.
- Reuse the store and controls with a new purpose and state version, requiring fresh approval.

## Decision

Use the existing store, coordinator and controls with a new executable-module purpose and
version-2 state. Read version-1 records only to validate their structure, then treat their
grants as empty. A new approval writes version 2; unknown versions and malformed state
remain fail-closed. Keep serialized writes, rollback, revocation draining and exact owner
checks unchanged. Fresh, purpose-specific approval enables external ESM modules to be fetched into the
inert compiled graph. Publication and execution still require the complete graph to pass
policy, ownership and currentness checks; approved bytes are not executed during compilation.

## Consequences

Existing diagnostics-only grants no longer authorize external resources and require a
person to approve again. The same revocation and ownership guarantees continue to apply.
External ESM preview uses the existing consent store and fetch path. The preview executes
only a complete published graph in the isolated guest described in the architecture.

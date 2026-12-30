# 0116: Proton CLI profile adapter

- Status: Accepted
- Date: 2026-12-30

## Context

Proton's first-party services are not available to Holi's service adapters. The
community `proton-cli` provides local encryption and a QR approval flow. Holi needs a
narrow opt-in connection without taking ownership of CLI credentials, exposing a
terminal or handling a password. CLI output is untrusted.

## Options considered

- Implement direct Proton API access, duplicating authentication and encryption.
- Expose the CLI as a general command runner, granting arbitrary commands and profile
  access.
- Use fixed, bounded main-only subprocess operations and a dedicated generated profile.

## Decision

The optional Proton plugin requires `proton-cli` 5.11.0, installed by the person from
its tagged release. Holi invokes the fixed `account login --qr` command with
`--no-color` and `--no-log`; the user approves the QR with an already signed-in Proton
app. Holi parses only the bounded stderr QR half-block grid, renders a black-and-white
SVG with a quiet zone and never returns CLI transcript, command fallback, secret or raw
stderr. An attempt expires in nine minutes. Cancellation, unmount and activation
shutdown abort it, and there are no automatic retries.

A safe generated isolated profile is used for each attempt, so Holi does not discover or
reuse arbitrary profiles. After successful approval, Holi separately checks the exact
profile's account identity and valid unlocked session before registering that identity.
Only fixed `--version` and JSON `account get` operations are used for that verification.
The host-owned encrypted provider account registry holds verified identity metadata, not
CLI credentials. One connected identity covers mail, calendar and contacts in the vault;
there is one disconnect action. Disconnect compares the observed binding IDs and never
revokes a Proton session or affects another profile. No actual mail, calendar or contacts
fetching is included. No raw API, Pass or arbitrary command is exposed.

## Consequences

Holi owns the user-facing approval flow without handling passwords or arbitrary profile
state. Missing or incompatible CLI versions and failed or expired approvals have a
manual retry path. A CLI release that changes the command or terminal rendering must be
reviewed before compatibility changes. Service fetching remains separate work. See
[Proton](../features/proton-cli.md) and [architecture](../architecture.md#plugins).

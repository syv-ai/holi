# 0116: Proton CLI profile adapter

- Status: Accepted
- Date: 2026-12-30

## Context

Proton's first-party services are not available to Holi's service adapters, while the
community `proton-cli` provides local encryption and its own interactive authentication.
Holi needs a narrowly scoped opt-in seam without taking ownership of CLI credentials,
profiles or login. The CLI can change independently and its output is untrusted.

## Options considered

- Implement direct Proton API access, duplicating the CLI's authentication and
  encryption responsibilities.
- Expose the CLI as a general command runner, which grants arbitrary commands and
  profile access.
- Use one fixed-version, main-only subprocess adapter, allowlisting structured
  operations and requiring an explicit profile.

## Decision

The optional Proton plugin requires `proton-cli` 5.11.0. Main invokes only `--version`
and the noninteractive JSON `account get` operation, with a fixed timeout, bounded
output, sanitized errors and an explicit validated profile argument. It validates the
release's account response and rechecks the returned profile, session and unlocked
state before exposing an identity. Login stays an interactive command the person runs
outside Holi. No profile enumeration, credential read, raw API, Pass or arbitrary
command is available.

The selected profile name is a local plugin setting, not a credential. Disconnect clears
only that binding and never calls Proton logout. Activation cancellation aborts child
processes and blocks subsequent commands after disablement. This plugin is independent
of Google and registers no mail, calendar or contacts provider operations; those are
separate work.

## Consequences

Holi can identify a single explicitly selected CLI profile without touching other
profiles or storing Proton secrets. Missing binaries, version mismatches, bad output,
expired sessions and timeouts leave a clear retry path. A CLI release that changes the
account response or required invocation must be reviewed before compatibility is
expanded. The adapter intentionally provides no Proton service features yet. See
[Proton CLI](../features/proton-cli.md) and [architecture](../architecture.md#plugins).

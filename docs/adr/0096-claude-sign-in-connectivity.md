# 0096: Claude sign-in connectivity in Linux acceptance

- Status: Superseded by [0097](0097-claude-sign-in-hosts.md)
- Date: 2026-12-27

## Context

Claude Code 2.1.319 checks api.anthropic.com before showing its native sign-in
prompt. The isolated desktop has no external route. Setting a local model URL
does not change this check.

## Options considered

- Giving the entire worker network access would also expose unrelated processes.
- Replacing the prompt would not exercise the native session.
- Permit only the pinned login process to request a connection to the API host.

## Decision

The foreground Claude Inbox and banner fixtures can opt in with
`HOLI_ALLOW_CLAUDE_API=1`. A loopback listener checks the client socket against
the pinned login process in the worker. A separate listener in the parent accepts
only authenticated requests on a private Unix socket and always dials
api.anthropic.com on port 443. The worker consumes the per-run capability before
launching the app. Neither listener terminates TLS.

## Consequences

The foreground checks depend on Anthropic availability and Linux process
visibility. The exception limits the destination, not the encrypted API paths.
The fixture supplies no credentials and leaves the prompt unanswered. Other
scenarios keep their existing network policy. The listeners and active connections
are closed as part of worker cleanup.

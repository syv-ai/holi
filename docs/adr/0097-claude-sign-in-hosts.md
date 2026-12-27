# 0097: Allow both Claude sign-in hosts

- Status: Accepted
- Date: 2026-12-27

## Context

The [single-host exception](0096-claude-sign-in-connectivity.md) let Claude Code
2.1.319 reach api.anthropic.com. It then exited before showing the native prompt
because its connection to platform.claude.com was denied.

## Options considered

- Keeping only the API host prevents testing the real sign-in terminal.
- Allowing a wildcard would expose unrelated hosts.

## Decision

Both listeners accept only the exact HTTPS authorities api.anthropic.com:443 and
platform.claude.com:443. The parent chooses the host from a fixed map. Keep the
opt-in, login process verification, private authenticated socket, end-to-end TLS
and cleanup requirements of [0096](0096-claude-sign-in-connectivity.md).

## Consequences

The foreground fixture depends on both services. Other destinations and ports
remain blocked. The tests supply no credentials and leave sign-in unanswered.

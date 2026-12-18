# 0011: Physically owned process lifetimes

- Status: Accepted
- Date: 2026-12-10

## Context

This record captures the existing implementation on the date above.

Holi launches helpers and agent processes whose lifetime must follow a vault,
session or app window. A process may outlive its initiating request, and stream
closure does not necessarily mean the operating system process has stopped.
Termination must also avoid killing an unrelated process that reused an identifier.

## Options considered

- Track only a pid and signal it later: vulnerable to pid reuse and descendants.
- Treat a closed output stream as process exit: can leave children running.
- Retain launch identity and operating-system ownership mechanisms, then distinguish
  process exit from stream completion.

## Decision

On POSIX, process identity is anchored with launch metadata and a journal/control
record so termination can verify the target rather than trust a bare pid. On
Windows, use job ownership to control launched process trees. PTY shutdown is an
explicit lifecycle operation; stream exit alone is not proof that the child process
has exited. Cleanup follows the owning session or application lifecycle.

## Consequences

Lifecycle owners can terminate and clean up their own process trees without
confusing reused identifiers with the original child. Platform-specific mechanisms
are necessary, and launch/control state must be maintained and cleaned reliably.
PTY callers must handle shutdown and process completion as distinct events. Any new
long-lived child process needs an explicit owner and a termination path. The
agent host's PTY lifecycle is in `apps/desktop/src/plugins/agent/main/host/pty.ts`;
provider process ownership is coordinated by
`apps/desktop/src/plugins/agent/main/host/ownership.ts` and
`apps/desktop/src/plugins/agent/main/host/windows-jobs.ts`.
See [agent sessions](../features/agent-sessions.md) and
[architecture](../architecture.md).

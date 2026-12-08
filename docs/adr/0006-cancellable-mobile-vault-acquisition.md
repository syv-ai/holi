# 0006: Cancellable mobile vault acquisition

- Status: Accepted
- Date: 2026-12-08

## Context

A TypeScript Promise does not move synchronous embedded Git transport off the
NativeScript UI thread. Rejecting that Promise early would release acquisition
ownership while native code could still write. Cancellation must preserve the
existing acquisition receipts, exclusive publication and durable selection.

## Options considered

- Race a cancellation Promise against synchronous transport: neither responsive
  nor physical cancellation, and unsafe for ownership.
- Rely only on progress callbacks or `git_remote_stop`: pinned libgit2 can remain
  blocked on a silent socket without observing either.
- Replace Git transport: duplicates the existing authentication and TLS boundary.
- Run native acquisition on a worker and make its existing socket stream
  cooperatively cancellable.

## Decision

Native acquisition copies its inputs, retains a thread-safe cancellation token
and runs clone transport on a native utility queue. Completion and optional
publication checkpoints reach JavaScript only on the main thread. TypeScript
keeps its existing request serialization and canonical-root hold until the native
operation actually finishes; listeners are detached afterward.

The pinned libgit2 build adds an operation-local, thread-local cancellation
callback to its socket stream. Hooked sockets use nonblocking I/O and blocking
readiness waits of at most 50 ms between cancellation checks. SecureTransport
continues using that stream with its existing certificate validation. Other
operations retain their ordinary stream behavior. Callback state is cleared on
every acquisition exit, and the build cache includes the patch helper checksum.
Native errors identify a taken cancellation path explicitly; an aborted signal
does not turn an unrelated transport or resource-limit failure into cancellation.
Stream-close scopes distinguish substantive I/O from TLS close-notify traffic:
cancellation can interrupt cleanup without marking the primary failure as a
cancellation. Nested close scopes are thread-local and reset with the operation.

The existing receipt publisher runs on a native worker without a second journal
or recovery coordinator. Before exclusive rename, cancellation retains the owned
stage and receipt. Once rename begins, publication finishes or reports its actual
failure, never rolls back because of cancellation. Cancellation before selection
activation preserves the previous selection and any published clone for offline
open. Successful selection persistence commits activation; there is no later
cancellation check that can relabel it. Checkpoint exceptions are contained on the
main thread and reported only after native work drains; an exception before
rename stops publication, while one after rename cannot interrupt durability.

## Consequences

Silent socket waits are interruptible without changing TLS, redirect or proxy
policy. DNS resolution remains synchronous and OS-bounded on the worker, so a
requested cancellation can wait for resolution; ownership is not released early.
The narrow libgit2 patch must be maintained with the pinned dependency. Native
transport stalls, rename checkpoints, process death and retry require actual
native verification in addition to portable orchestration tests.

# 0006: Cancellable mobile vault acquisition

- Status: Accepted
- Date: 2026-12-08

## Context

A TypeScript Promise does not move synchronous embedded Git transport off the
NativeScript UI thread. Rejecting that Promise early would release acquisition
ownership while native code could still write. Cancellation must preserve the
existing acquisition receipts, exclusive publication and durable selection. Managed
fetch and push have the same UI-thread and ownership constraints, with local draft
checkpoints, journaled integration and retained conflicts that cancellation must preserve.

## Options considered

- Race a cancellation Promise against synchronous transport: neither responsive
  nor physical cancellation, and unsafe for ownership.
- Rely only on progress callbacks or `git_remote_stop`: pinned libgit2 can remain
  blocked on a silent socket without observing either.
- Replace Git transport: duplicates the existing authentication and TLS boundary.
- Run native acquisition on a worker and make its existing socket stream
  cooperatively cancellable.

## Decision

Native acquisition and managed fetch/push copy their inputs, retain a thread-safe
cancellation token and run transport on a native utility queue. Completion and optional
publication checkpoints reach JavaScript only on the main thread. TypeScript
keeps its existing request serialization and canonical-root hold until the native
operation actually finishes; listeners are detached afterward.

The pinned libgit2 build adds an operation-local, thread-local cancellation
callback to its socket stream. Hooked sockets use nonblocking I/O and blocking
readiness waits of at most 50 ms between cancellation checks. SecureTransport
continues using that stream with its existing certificate validation. Other
operations retain their ordinary stream behavior. Callback state is cleared on
every transport exit, and the build cache includes the patch helper checksum.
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

Managed transport completion is delivered once on the main thread. Publication tree
authorization and plan construction stay on JavaScript's thread; the worker revalidates
remote, selected branch and native identity before transport, including under the
native snapshot. Plan head/base and advertised-branch checks still gate push. Fetch
updates only the selected branch's tracking ref.

Working-copy fetch, fetch-and-integrate and publication, and the draft coordinator's
network operations, capture their optional signal at invocation. They refuse pre-aborted
or queued-aborted work before transport. Listeners cancel only the native token and
remain attached until actual completion; abort never races the completion Promise or
releases the canonical-root hold early. Other roots remain usable. Cancellation is
checked before subsequent phases, including the single non-fast-forward fetch,
integration and publication retry, but does not interrupt an already-started draft
checkpoint or journaled integration. Drafts, local commits and retained conflicts remain
recoverable. There is no check after final confirmed success, and an unrelated failure
is never relabeled solely because the signal is aborted. A remotely accepted push whose
response is cancelled remains accepted; neither cancellation nor publication of one
checkpoint establishes synchronization of newer drafts or both directions.

## Consequences

Silent socket waits are interruptible without changing TLS, redirect or proxy
policy. DNS resolution remains synchronous and OS-bounded on the worker, so a
requested cancellation can wait for resolution; ownership is not released early.
The narrow libgit2 patch must be maintained with the pinned dependency. Native
transport stalls, rename checkpoints, process death and retry require actual
native verification in addition to portable orchestration tests. The managed iOS
scenarios exercise authenticated fetch/push advertisement and pack stalls, accepted
pushes with withheld responses, drainage, retry and offline reopening after an existing
owned process-death checkpoint; they reuse the acquisition cancellation markers and
disposable Git fixture.

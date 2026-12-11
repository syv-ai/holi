# 0019: Lease opt-in community sidebar servers from vault activation

- Status: Accepted
- Date: 2026-12-11

## Context

Community sidebar backends sometimes need to work while their view is closed. Their
existing process supervisor already owns ports, readiness, scoped authorization, native
cleanup and per-vault identities. A view-only lease makes background operation depend on
someone having opened that view. Each usable managed vault remains active even when the
UI displays another vault. Code consent and agent delegation are separate approvals.

## Options considered

- Keep servers view-owned: simple, but no work before or after a visible view.
- Keep an invisible iframe mounted: conflates presentation and process lifetime and can
  create visits or execute renderer code merely to keep a backend alive.
- Add a daemon, scheduler, headless runtime or plugin-specific host path: duplicates
  supervision, credentials and teardown, and broadens the contract unnecessarily.
- Give vault activation a lease on an explicitly opted-in existing sidebar server.

## Decision

Accept optional strict boolean `sidebar.background`. Preserve omission rather than
normalizing it to false, keeping legacy manifest fingerprints and grants stable.
Explicit changes remain part of the complete manifest identity.

Use one authorized server module for capabilities and activation. Background acquisition
reuses admission, fingerprint checks, post-port validation and instance-bound opaque
leases. Recheck the opt-in at final admission. The activation and every view hold
separate leases on the same supervisor key, process and port. The background module
owns intent generations, cancellation, failure latching, explicit retry and disposal.
It observes the owner's existing server-event seam, not a polling loop.

Refresh reconciles agent delegation before sidebar replacement, stops old exact servers
including their view leases, and observes pending starts asynchronously. Neither readiness
nor provider or native drains hold the machine mutation FIFO. Disablement and disposal
cancel intent synchronously; late acquisition releases its lease instead of reviving an
obsolete intent. Stop owned processes before joining pending starts. Native cleanup
without proof blocks replacement and remains a reported failure.

Display failures through existing check hints and Check again. Do not retry failed
identities on list or snapshot reads. Allow explicit retry, changed identity, a new
activation and successful view starts to recover. Show the command and closed-view
lifetime before release consent, and keep a background disclosure in settings for
trusted folders too. Background operation never grants agent access; delegation remains
bound to the installation, manifest, pin, vault and configured provider as in ADR 0008.

## Consequences

A general manifest opt-in enables backend work without any view, hidden iframe, new IPC,
dependency or application-specific code. Closing a view no longer stops an opted-in
backend; disabling it, removing its vault or quitting Holi does. Failures require an
explicit recovery opportunity rather than silently restarting in a loop. The host must
continue testing shared process identity, per-vault isolation, cancellation and native
ownership failures through production activation and the existing owned-program seams.

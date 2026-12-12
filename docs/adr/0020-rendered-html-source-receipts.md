# 0020: Rendered HTML source receipts

- Status: Accepted
- Date: 2026-12-12

## Context

A rendered document can differ from both its hidden source editor and the latest
filesystem contents. Clearing unread changes requires proof of the source actually
installed in the current successful presentation, without changing HTML origins,
relative resources or sandbox permissions.

## Options considered

- Acknowledge on iframe load or reread the source: neither establishes which bytes
  the current document displayed.
- Rewrite HTML into a guest reporting its own success: changes document behavior
  and trusts untrusted content as evidence.
- Correlate the existing protocol response with native frame completion: preserves
  document bytes and gives main ownership of presentation evidence.

## Decision

Main issues a one-visit HTML publication URL retaining the original document path.
The shared native request listener correlates a document request with its window
and frame. The HTML protocol captures the same bytes returned in its successful
response; only native completion of that exact current frame publishes their
fingerprint. Navigation, failure, context replacement and release retire the proof.

The renderer compares that fingerprint with the existing committed-revision
receipt. HTML receipts retain the native publication validity predicate, so losing
the presentation also invalidates a receipt already in flight. Visibility and agent
locks retain the renderer guards. MDX uses its existing native readiness contract
and the immutable source associated with its compiled publication instead. Its text
receipt also retains exact native execution validity through consumption and final
seen-state publication, so stale renderer polling cannot acknowledge a failed guest.

## Consequences

HTML sandbox, origin, resource resolution and bytes remain unchanged. Ambiguous
native correlation leaves content unread rather than preventing rendering. Native
frame identity and lifecycle require actual Electron acceptance in addition to
Node and renderer regressions. This does not acknowledge unrelated folder children
or extend community presentation trust.

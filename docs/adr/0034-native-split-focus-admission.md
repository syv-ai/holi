# 0034: Native split focus admission

- Status: Accepted
- Date: 2026-12-17

## Context

Keyboard events in sandboxed HTML frames do not bubble into the shell. Browser pages
have separate native WebContents. Neither surface may choose shell commands or gain
application IPC authority merely to move focus out of a split member.

## Options considered

- Replay every Alt key into the shell: consumes page input even when no split action
  is available.
- Inject a page bridge or trust iframe messages: expands untrusted document authority
  and does not establish native source ownership.
- Admit only current split chords using the authenticated shell report and native
  presentation ownership, then revalidate in the renderer.

## Decision

The shell reports a fresh revision, displayed split members and the split focus keys
available in its current shortcut table and live handlers. A modal disables admission.
Shared rules own the four bindings and exact native modifier normalization.

Main intercepts only admitted chords. Core identifies an HTML source through its
current publication nonce and native ancestor frame, independently of read-receipt
completion. Browser identifies its own attached page and retains its presentation and
attachment guards through the existing event queue. Context replacement, vault departure
and shell-document retirement revoke native admission.

Delivery carries the revision, source member and keyboard data. The renderer rechecks
the revision, visible source pane, live binding, mode and modal state, focuses the source
member, then invokes the existing split handler and DOM-focus handoff. No page receives
a privileged bridge, and application-sender authentication and sandbox permissions are
unchanged.

## Consequences

Ordinary page Alt input remains native when admission is missing or invalid. Returning
to the same workspace does not revive an earlier revision. Reports can briefly lag UI
changes, so renderer revalidation remains mandatory. Native frame correlation and
WebContents input routing still require actual Electron acceptance; hermetic tests do
not substitute for that evidence.

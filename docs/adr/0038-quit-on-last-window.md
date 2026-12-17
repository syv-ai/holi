# 0038: Quit on last window

- Status: Accepted
- Date: 2026-12-17

## Context

Holi has no background-only mode, but its tray and platform-specific last-window behavior
allowed the application to remain alive after every window closed. That leaves hidden
state and work running without a visible way to recover it. The existing quit flow owns
confirmation, authenticated renderer buffer flushing, and normal teardown; it must remain
the one path for shutdown. Window close also has its own authenticated buffer flush and
optional plugin preparation, and closing one of several windows must not stop the rest.

## Options considered

- Keep background work alive in the tray: preserves unseen work but creates a hidden
  application state and depends on a platform tray.
- Quit immediately after native window closure: skips the existing confirmation and
  renderer flush guarantees.
- Route a successfully prepared last-window close through the existing quit coordinator
  and teardown: retains the established safety checks while distinguishing last-window
  closure from closing a secondary window.

## Decision

Remove the tray and its keep-alive mechanism. Closing a non-last Holi window performs its
existing authenticated close preparation and closes only that window. Once the last window
has flushed its buffers and completed its optional close preparation, it requests the
existing confirmed quit flow. Quit cancellation or failed cleanup keeps Holi open and
usable. Explicit Quit is unchanged. Every platform, including macOS, quits after last
window closure. Login startup opens its initial application window visibly too. Hidden
rendering workers are not application windows and do not postpone last-window quit.

## Consequences

Background workers and vault processes no longer preserve a hidden Holi process. Closing
the last window can run plugin confirmation and global cleanup after its window-close
flush, while the renderer remains available for the quit flow's authenticated flush. A
cancelled confirmation or cleanup refusal releases the window-close renderer freeze and
leaves the current window available to edit and retry.
The agent's opt-in tab-close policy remains unchanged, but its former tray lease is
removed. This supersedes the last-window keep-alive consequence in [ADR 0034](0034-opt-in-agent-tab-lifetimes.md).

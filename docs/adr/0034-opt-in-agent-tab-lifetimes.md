# 0034: Opt-in agent tab lifetimes

- Status: Superseded by [ADR 0038](0038-quit-on-last-window.md)
- Date: 2026-12-16

## Context

Agent sessions currently outlive their tabs. Some users want closing a tab or window to
stop the represented session, without interrupting unattended work. Rendered views also
unmount on vault switches and layout changes, so component disposal cannot express that
intent. On non-macOS platforms, ordinary last-window quit can stop every vault.

## Options considered

- Stop on view unmount: conflates navigation with explicit closure.
- Let each plugin intercept native windows: duplicates save ordering and Electron
  lifecycle policy, and risks bypassing core's authenticated flush acknowledgement.
- Keep core's inventory and close handshake generic; let the agent interpret its own
  tabs and apply an opt-in policy through existing stop owners.

## Decision

Use the third option. Store the preference machine-locally, default off. Observe
committed per-vault tab membership, including session descriptors, hidden tabs and split
members. The renderer sends typed session or terminal targets to a UI-only agent
capability. Main resolves terminals from authoritative associations, deduplicates stops,
reads the effective setting and awaits the same process-owner termination used by Stop.
Unknown or already-ended targets are harmless; refusals remain visible.

Native window close first flushes buffers through the authenticated existing channel,
then awaits running plugins' optional window-close preparation hooks over captured tabs.
A changed vault or newly opened tab rejects preparation; tabs removed by successful
termination do not invalidate it. Failure or timeout keeps the window open. Ordinary
Quit remains a distinct all-vault shutdown operation.

A vault activation can hold a lifetime-owned keep-alive lease reported alongside
background workers. The agent holds one while the preference is enabled, even when
its own vault has no sessions. Another active vault may have untabbed work and a
different preference, so tying the lease only to this vault’s sessions could kill
that unrelated work through last-window quit. Failed cleanup retains that lease until its owner
confirms termination.

## Consequences

The keep-alive/tray consequence is superseded by [ADR 0038](0038-quit-on-last-window.md):
closing the last window now follows confirmed quit on every platform.

Default detach-and-reopen behavior is unchanged. Explicit tab close can report a stop
failure after the tab has gone; Sessions remains the recovery surface. Window closure
can wait for process termination or remain open on failure. Closing the last window may
leave Holi in the tray while any active vault opts in, even with no live sessions,
to preserve unrelated work without cross-vault inventory coupling; explicit Quit stops all
vaults. Core gains a small plugin lifetime seam without depending on agent providers.

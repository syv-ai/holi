# 0005: Linux native banner window ownership

- Status: Accepted
- Date: 2026-12-08

## Context

The contained Linux acceptance flow clicks a native notification banner only after
proving that the visible window belongs to the private notification daemon. Dunst
1.5 does not publish `_NET_WM_PID`, so a property-only lookup cannot identify its
window. The desktop server's XRes 1.2 window-resource query supplies the client PID
from the X server, but that PID is expressed in the server's PID namespace. A server
outside the contained worker cannot be compared safely with the worker's daemon PID.

## Options considered

- Trust the window class or `_NET_WM_PID`: class identifies a candidate, not its
  owner, and an X client can set or spoof the property.
- Pause or signal a process to infer ownership: a process's response does not prove
  which client created the window.
- Expose host process information or add a broker: this weakens containment and
  adds a privileged identity path.
- Own the authenticated Xvfb server inside the worker and require XRes identity.

## Decision

The Linux desktop module creates and owns its Xvfb display with dynamic displayfd,
private cookie authentication, TCP disabled, bounded readiness and owned cleanup.
The worker creates a separate display for native banner interactions so the X
server and daemon PID values share the worker PID namespace.

Visible Dunst class is discovery only. Before a click, the acceptance requires one
visible Dunst window whose XRes 1.2 client PID equals the live notification daemon.
If `_NET_WM_PID` exists it must agree; its absence is accepted only with the
mandatory XRes proof. The private bus owner and sender, daemon, window identity,
geometry and recorder are rechecked immediately before pointer input. Missing or
ambiguous identity fails closed. No class-only, property-only, signal or pause
fallback is permitted.

## Consequences

Linux native acceptance stages and links against XRes and X11. Evidence records the
kernel-derived owner method, daemon PID, owned display PID and PID namespace. The
XRes result is authoritative only because the X server is owned by the same
contained worker whose process identities are being checked.

# 0009: Open community-frame article links in the native browser

- Status: Accepted
- Date: 2026-12-11

## Context

Community sidebar apps run in isolated loopback frames. The native window guard already
intercepts links that leave their registered origin, but sent every such link to the system
browser. News needs full publisher pages in Holi instead of a separate extracted reader or a
publisher iframe. Its controls also need ordinary Vim hints inside native settings dialogs.
Community processes must not receive a general renderer capability bridge or CLI credential
just to open a page.

## Options considered

- Keep system-browser exits: safe but loses Holi tabs and their existing Vim controls.
- Embed publishers in community frames: unreliable framing policies and an unnecessarily
  changed trust and script model.
- Add a privileged message bridge or unconditional Browser dependency to Community: broader
  authority or forced enablement for an optional integration.
- Route the existing native frame-exit event through the host's UI capability door.

## Decision

For in-place links leaving a currently registered community-frame origin, the native window
first prevents navigation. Core opens HTTP(S) destinations through the enabled Browser
capability in the visible vault, producing a normal native browser tab. It falls back to the
system browser only when Browser is unavailable; existing mail and telephone handlers remain
external. Popup routing and scheme-backed frames retain their previous behavior.

Capture the source frame, owning window and displayed vault before asynchronous capability
discovery. Recheck that the source document is attached at its original URL, its origin lease
still exists, and the same window and vault remain displayed. Check again immediately before
invocation. A revoked or replaced source cannot redirect the operation into another vault.
Browser runtime failures are reported in activity rather than retried externally. No new
credential, preload member, network API or process permission is introduced. Existing public
URL-scheme validation and the Browser's native navigation and ownership guards still apply.

Allow the existing authenticated community Vim-hint bridge to discover controls inside an
open native dialog. Scope candidates to the last visible overlay and keep other overlays,
editable text, composition, disabled controls and occluded elements excluded. Icon-only
controls supply accessible names. Keep revision, geometry and hit-test checks on activation.

## Consequences

Community apps can use ordinary same-frame links and existing accessibility semantics, with
no dependency on Browser being enabled. Native pages retain publishers' own scripts, ads,
login prompts and restrictions; this is navigation, not a way around access controls.
Older hosts continue opening those links externally. Community apps using a new-window target
also retain external popup behavior. Native dialog hints no longer require a separate keyboard
adapter, while custom menus and non-native dialogs keep their own keyboard handling.

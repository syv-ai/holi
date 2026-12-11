# 0016: Start MDX rendering before native attachment

- Status: Accepted
- Date: 2026-12-10

## Context

Electron 43.1.0 creates a `WebContentsView` with logical `show: false` when the
preference is omitted. In this state, a detached MDX guest does not complete
animation frames or deliver native color-scheme media changes. Attaching it to
make those events run would expose an incomplete preview before its module graph,
initial React commit, theme and bounds are settled.

## Options considered

- Keep the default and attach early, exposing an incomplete preview.
- Pump screenshots, synthesize focus or media events, or use an offscreen surface
  as readiness signals, which do not match native rendering behavior.
- Set the constructor's logical `show` preference while keeping the view
  physically detached until startup is ready.

## Decision

Set `show: true` at `WebContentsView` creation, with the existing secure
preferences unchanged. Keep the staged module-link, first-mount and theme/bounds
settlement before adding the view to the window. Readiness remains the host's
runtime settlement through an animation frame, `flushSync`, and a second
animation frame; native bounds are assigned and checked independently before
attachment. This does not promise an initialized detached viewport: its size may
remain zero. `show` is intentionally
read by pinned Electron 43.1.0 but absent from the exposed WebPreferences
TypeScript declarations, so the construction uses a local explicit type
extension; this is a compatibility cost to verify against Electron upgrades.

## Consequences

The guest can commit React DOM and receive trusted native media-query changes while
physically detached, without screenshots, fake events, early attachment or extra
privileges. Logical visibility is not physical visibility. Existing hidden and
occluded presentation retirement, including pending startup, and native
regression coverage remain authoritative; no background-policy workaround is
introduced. See [the editor](../features/editor.md) and
[architecture](../architecture.md#8-security-boundaries).

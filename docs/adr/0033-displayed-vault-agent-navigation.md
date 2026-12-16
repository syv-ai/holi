# 0033: Display authority for agent-driven navigation

- Status: Accepted
- Date: 2026-12-15

## Context

Usable registered vaults remain active, including agents and sync. Availability alone must not let a background agent switch the person away from the displayed vault. Explicit user navigation must remain available, including notifications and Holi links.

## Options considered

- Suspend non-displayed vaults: breaks background sessions and sync.
- Tighten the runtime fence: refuses legitimate background work unrelated to presentation.
- Fence presentation separately: preserves runtime availability while distinguishing agent requests from user navigation.

## Decision

Keep runtimes active. Require agent-driven opens and screenshots to retain the originating display lease and existing source window/document. Capture screenshot authority before queueing and recheck it until capture completes. Such requests never create a replacement window.

Main assigns navigation provenance. A bounded, sender-owned receipt supplies admission before a displayed-only renderer request changes state; display and document retirement expire it, including an A-to-B-to-A return. Renderer selection revisions and navigation epochs also fence asynchronous admission and location responses. Main awaits acknowledgement instead of reporting queued requests as opened. Explicit user notifications and Holi links may switch vaults and retain selection recovery.

## Consequences

A background agent can continue working without taking over the screen. Stale or unavailable presentation fails rather than retargeting another vault or document. Runtime availability and presentation authority stay separate, at the cost of one admission round trip and bounded receipt state for programmatic opens.

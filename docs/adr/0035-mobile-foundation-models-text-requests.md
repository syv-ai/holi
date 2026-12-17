# 0035: Explicit on-device Foundation Models text requests

- Status: Accepted
- Date: 2026-12-17

## Context

iOS exposes Foundation Models availability but not a request interface. Text generation
needs an explicit, bounded native seam without turning mobile compatibility diagnostics
into inference acceptance.

## Options considered

- Reuse a long-lived session: couples requests and their lifetime.
- Expose streaming tasks through JavaScript: leaks Swift concurrency and cancellation
  details into callers.
- Create a fresh native session for each explicit request: keeps isolation and task
  lifetime inside Swift.

## Decision

Expose an explicit one-shot text prompt request backed by a fresh
`LanguageModelSession(model: SystemLanguageModel.default)`. Keep asynchronous work,
cancellation and callback ownership native. Disable tools by using the session without
tools. Compatibility diagnostics exercise blank-input rejection and immediate
cancellation only; they do not generate text.

## Consequences

Requests are isolated and cancellable, with no persistence, filesystem access, automatic
trigger or cloud fallback. Physical-device generation remains unverified by simulator
compatibility evidence.

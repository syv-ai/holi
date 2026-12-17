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
tools. The request is an NSObject with an immutable request ID and `cancel` selector.
The bridge sends JSON strings rather than relying on NSDictionary-to-JavaScript object
conversion. Events contain request identity and snapshot/complete text or structured
error/cancellation data. Snapshots replace previous text, including revisions; normal
stream exhaustion completes with the last cumulative text.

Cancellation synchronously marks the request and cancels its actual Swift task. Queued
start and progress check that mark. Main-queue asynchronous delivery arbitrates one
terminal callback and releases the callback and task handle; cancellation can supersede
queued completion until terminal delivery commits. The TypeScript interface validates
the complete envelope and request identity, fences cancelled and terminal requests,
and contains callback exceptions. Malformed integration emits one `integration-error`
and cancels underlying work; invalid start integration throws that stable error before
returning a request.

Blank input is rejected natively before session creation, not in TypeScript. Simulator
requests explicitly refuse inference. Normal compatibility diagnostics exercise native
blank-input rejection through the public TypeScript interface, then synchronously
cancel a second request before queued model start. They record request-correlated
terminal events and `NSThread.isMainThread` observed inside JavaScript callbacks, and
retain that evidence if later compatibility work fails. Host validation requires that
evidence; recovery phases do not run the probe. No diagnostic generates text.

## Consequences

Requests are isolated and cancellable, with no persistence, filesystem access, automatic
trigger or cloud fallback. Physical-device generation remains unverified by simulator
compatibility evidence. Real inference requires an explicit consumer-supplied prompt;
there is no UI, tool, filesystem, conversation or automatic-generation interface. The
native queue/task lifetime and SDK compatibility must remain checked independently of
the asynchronous portable native fake.

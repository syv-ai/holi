# 0036: Mobile Foundation Models session continuity

- Status: Accepted
- Date: 2026-12-17

## Context

One-shot text requests intentionally isolate model context. Some explicit mobile consumers
need sequential turns in one retained Foundation Models session without exposing model
objects or tasks to JavaScript.

## Options considered

- Reuse the one-shot interface: cannot preserve context and changes its isolation contract.
- Expose Foundation Models sessions directly: leaks native lifecycle and concurrency.
- Add a separately owned native session handle: retains context while preserving one-shot
  behavior and native cancellation ownership.

## Decision

A created text session performs no inference. Swift owns its sequential generation admission,
retained tools-disabled model session, cancellation, and disposal. A cancelled admitted turn,
disposal, or generation failure invalidates the session; blank, unavailable, and simulator
preflight refusal does not. Rejected overlapping work cannot cancel the admitted turn.

Expose `createFoundationModelsTextSession()` with `start(prompt, onEvent)` and `dispose()`.
Admission is synchronous in the native handle; busy and disposed rejections arrive
asynchronously through ordinary request events, never as JavaScript lifecycle exceptions.
TypeScript shares the one-shot checked request implementation and owns only envelope
validation, request cancellation fencing and terminal delivery, not session admission or
disposed state.

Keep the admitted slot occupied through queued completion until terminal delivery commits.
Release it before invoking the successful callback so the listener may start a follow-up
turn. Cancellation before that commit permanently disposes the admitted session, fences
queued progress and completion and cancels its actual task. Synchronous, idempotent disposal
uses the same arbitration and produces one asynchronous cancelled event for active work.
Terminal commit releases the request's callback, task and owning session references.
Preflight refusals create no generation and retain successful context; unavailable errors
include the availability reason.

One-shot requests create independent session handles and use this same lifecycle and
production adapter wrapping `LanguageModelSession`. An internal generation factory and
callback scheduler allow a compiled Swift contract harness to substitute a controlled
scripted adapter. The harness executes production session/request operations, including
observable prior-turn context and isolated one-shot outputs, without running inference.
The existing native compatibility diagnostic creates a session handle, checks blank-input
rejection and disposes the handle before its independent one-shot cancellation probe.
Its report format remains unchanged and neither probe generates text.

## Consequences

Session continuity is explicit and scoped to one handle. It is not persisted or shared with
one-shot requests. Cancellation invalidates continuity rather than promising a reusable
partially cancelled model context. Existing simulator refusal and diagnostics remain in
place; this does not establish physical-device inference behavior.

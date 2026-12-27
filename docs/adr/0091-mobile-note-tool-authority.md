# 0091: Mobile note tool authority

- Status: Accepted
- Date: 2026-12-27

## Context

A person can ask about one passage without sharing the rest of the note. An answer
may suggest a replacement while the draft, saved file or active vault changes.

## Options considered

- Give Swift vault access: duplicates path rules and bypasses the draft coordinator.
- Parse streamed prose as edits: partial answers could become ambiguous instructions.
- Bind tools to one captured passage or note and treat proposals as data.

## Decision

Keep the tools-disabled text APIs in ADRs 0035 and 0036. Give Ask AI a separate
on-device session, scoped to the foreground note panel. Swift owns model turns and
pending tool calls. The TypeScript controller supplies read and search results from
one public draft snapshot. Tools take no path and cannot request a broader scope.

Only a completed turn can present a structured replacement. Approval consumes the
proposal once. The existing draft coordinator checks the active context, draft and
storage revision before accepting the replacement. Publication follows the ordinary
local save path. Sync remains an explicit, separate action.

## Consequences

Follow-ups can use prior turns, but leaving the context ends the session. A change
to the underlying note can require another proposal. Cross-note searches are not
supported. The mobile app needs no agent server, cloud fallback or filesystem access
from the model provider.

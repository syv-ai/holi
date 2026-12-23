# 0055: Mail triggers use message-added history

- Status: Accepted
- Date: 2026-12-22

## Context

A mail automation should react to a new incoming message, not an old thread that
returns to a query after reading, relabelling or first-page displacement. The owner
chose new-message-only semantics and rejected suppressing genuine arrivals because
their dates are old or equal to a baseline floor.

The memory and timestamp-floor proposal in [ADR 0052](0052-a-mail-trigger-remembers-threads-and-keeps-its-first-floor.md)
was not adopted. Gmail already exposes message-added evidence, and the Google
plugin already uses its history API for other purposes.

## Options considered

- Remember thread summaries and a timestamp floor. This depends on ordering and
  dates and can suppress genuine arrivals; bounded memory can forget old threads.
- Enumerate every matching thread at startup. This adds baseline work and still
  cannot distinguish a later label change from a newly added message.
- Read message-added history and independently check the existing Gmail thread
  query. This gives arrival evidence without dates, at the cost of more requests
  and an explicit policy for an expired history cursor.
- Reuse the unread-banner cursor. Banner eligibility and expiry recovery differ
  from automation semantics; their state must remain independent.

## Decision

Each active query/account watch owns an in-memory detector in
`google/main/mail-trigger.ts`. A fresh watch captures the account profile history
ID, then reads `history.list` for `messageAdded` from that cursor, including
additions between baseline capture and its first history request. Existing mail
is not enumerated or emitted as a baseline. No timestamp or thread-list ordering
is used to decide whether a message arrived.

The detector reads each added message’s metadata. Sent, draft and primary-own
sender messages are excluded using that message, not the thread’s latest reply.
The configured query retains Gmail thread-search semantics: paged `threads.list`
results establish membership when the addition is evaluated. A label-only change
is not an addition; a message whose thread no longer matches is not emitted.

History and query continuation state survives bounded polling work and temporary
read failures. An intermediate mailbox history ID cannot skip continuation pages.
A terminal cursor and pending candidates can coexist, but pending work is handled
before reading the next range. Completed siblings are not replayed by a failed
read. Missing metadata remains unresolved rather than being classified as old
mail. Oversized or malformed history fails visibly rather than being truncated.

An expired history cursor is reported through the existing Output log. The watch
keeps its cursor and does not automatically take a new baseline. A person must
review the missed interval before deliberately starting a fresh watch; that new
watch monitors from then and does not replay the gap. This does not change the
unread banner’s separate silent-baseline recovery policy.

`triggers.ts` retains watch ownership, interest leases and account isolation. Each
poll refreshes its binding guard without losing the same-session detector. Reads
recheck ownership, and retired watches cannot publish. The API credential lookup
requires the captured account session rather than accepting a replacement grant.
Events keep the existing thread ID and sender fields and use the added message ID
as their stable version. The automation router’s dedupe policy is unchanged.

## Consequences

- Older-, equal- and undated additions are eligible. An old thread resurfacing or
  a label being restored is not, without a new message-added record.
- Baseline capture, history, metadata and query matching need authenticated reads.
  Broad queries, bursts and retries can take several polls; unresolved work can
  delay later arrivals. No delivery deadline is promised.
- Query matching is evaluated when processed, not as a historical snapshot of the
  query at arrival time. This is not a general “entered query” trigger.
- State is not persisted. App restart, interest expiry and a real watch/account
  replacement end the watch; the next one starts from a new baseline. A long
  suspension can expire the interest lease. There is no closed-app catch-up.
- History expiry and permanently unreadable messages need attention; the detector
  does not hide them by declaring a fresh baseline or a successful evaluation.
- Stable message versions support normal dedupe, not exactly-once execution. A
  publication failure can be retried, and neither this detector nor the router
  guarantees that an automation or an email is delivered exactly once.
- Existing OAuth scopes and native permission prompts remain unchanged.

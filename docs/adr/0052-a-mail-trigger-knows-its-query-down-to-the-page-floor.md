# 0052: A mail trigger knows its query down to the floor of its page

- Status: Proposed
- Date: 2026-12-22

## Context

The Google plugin's `mail` trigger source (`src/plugins/google/main/triggers.ts`) reads a fresh
first page of up to 25 threads per query and connection every 5 minutes, while an approved
schedule listens. A thread is an event when it is new to the query or its latest message is, and
not when that message is the person's own. The first look after a start is the baseline.

The source compared each page with the page before it and nothing else. When a query finds more
threads than one page holds, a thread can come onto the page without anything having happened to
it: the threads above it left (read, archived, unlabelled). It was pushed off earlier, or it was
below the page since the baseline and never seen. Either way it was taken for new and started a
run, each time it surfaced. With `is:unread` and more than 25 unread threads, reading one mail
started a run for an old one.

## Options considered

- Remember every thread seen, beyond the current page, bounded by count or age. It does not cover
  a thread that was below the page at the baseline, which the source never saw, and an entry that
  is dropped for the bound fires again when its thread returns.
- List the query's thread ids at the baseline (ids alone, up to 500 a call) and remember them.
  Covers more, at the cost of extra calls, a second bound, and the same blind spot beyond it.
- Fire only for a latest message newer than the baseline time. No memory, but a thread that
  entered the query with an older message (a label put on last week's mail) would never fire, and
  a thread that fired, dropped off and returned would fire again.
- Fire only for a latest message newer than the newest one seen so far. A mail that enters the
  query with a date under that mark is missed, as above.
- Keep, with the page, the date of its oldest thread when the query goes on past the page (the
  floor), and treat a thread not on the previous page as new only when its latest message is
  newer than that floor.
- Dedupe longer in the automations router. The router hears what a source tells; it cannot tell
  a thread that surfaced from one that is new, and a longer memory there only moves the hour.

## Decision

The floor. A page that ends the query (`nextPageToken` absent) is the whole of what the query
finds, so a thread missing from it has left the query and one that appears is new to it, as
before. A page with more behind it shows the query down to its oldest thread's latest message
time, read from the page's own data (`internalDate`, which the summary's `date` carries). At the
next look, a thread that was not on that page and whose latest message is no newer than the floor
came from below it and is no event. A thread known from the previous page fires on a changed
latest message, as before.

The floor is kept with the page's versions, per query and connection, and goes when they go: a
new binding, a lost connection, a watch nobody listens for. Nothing else is remembered, so the
state stays bounded by the page. A page with more behind it on which no thread could be read
keeps the previous floor.

The router's one hour dedupe stays as it is. It absorbs an occurrence told twice; it was never
the place where a surfaced thread could be recognised.

## Consequences

- A thread that leaves the first page and returns unchanged, or surfaces for the first time
  because others left, starts no run. A newer message from someone else still does; the person's
  own still does not.
- A thread that leaves the query and enters it again above the floor (a mail marked unread
  again, a label put back) is new to the query and fires again, once the router's hour has
  passed. That is the contract's "new to the query", not a repeat of the fault.
- A thread that enters a long query with a latest message older than the floor is not an event.
  It would not have been on the first page in any case.
- The rule leans on Gmail listing threads newest first, which its API reference does not
  promise. Where the order differs, the source errs towards the old behaviour (an event for a
  surfaced thread), not towards silence for new mail above the floor.
- Mail that arrived while Holi was closed still does not fire; the first look is the baseline.

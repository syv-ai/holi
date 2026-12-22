# 0052: A mail trigger knows its query down to the floor of its page

- Status: Proposed
- Date: 2026-12-22

## Context

The Google plugin's `mail` trigger source (`src/plugins/google/main/triggers.ts`) reads a fresh
first page of up to 25 threads per query and connection every 5 minutes, while an approved
schedule listens. As the source is written and tested, a thread is an event when it is new to
the query or its latest message is, and not when that message is the person's own, and the first
look after a start is the baseline.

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
  fired, dropped off and returned would fire again.
- Fire only for a latest message newer than the newest one seen so far. A thread that enters the
  query with a date under that mark is missed, even when it lands in the middle of the page.
- Ask Gmail what was added: `users.history.list` with `messageAdded`, which the mail readers
  already use (`mail-sync.ts`, `mail-attention.ts`, `mail-label-classifier.ts`). It names new
  messages exactly, tells a draft and the person's own mail by label, and needs none of the
  inferences below to stay quiet about a surfaced thread. It loses here on three counts. It
  answers "a message arrived", not "a thread is new to the query", so a label put on a thread or
  a mail marked unread again would stop being an event, which the source does today and its
  tests hold. History is not scoped to a search query, so the source would still read the
  query's first page to learn which of the new messages' threads it finds, and a burst larger
  than the page would still hide some. And it needs a cursor of its own per connection, with a
  baseline and a recovery path for an expired one, kept apart from the mail readers' cursors.
  If "new to the query" without new mail is ever dropped as an event, this is the better
  mechanism and should replace the floor.
- Keep, with the page, how far down the query the source has seen (the floor), and treat a
  thread that was not on the previous page as new only when it is above that.
- Dedupe longer in the automations router. The router hears what a source tells; it cannot tell
  a thread that surfaced from one that is new, and a longer memory there only moves the hour.

## Decision

The floor, with the stretch it skipped.

A page that ends the query (`nextPageToken` absent) is the whole of what the query finds. After
such a look nothing is below the page, so at the next look any thread not on it is new to the
query.

A page with more behind it shows the query down to the time of its oldest thread's latest
message, taken from the summary's `date` (Gmail's `internalDate`, or the `Date` header where
that is missing). That time is the floor. At the next look, whether or not that look's page ends
the query, a thread that was not on the previous page and is no newer than the floor is taken
to have come from below it and is no event. At the look that first ends a query, a thread from
under the old floor therefore stays quiet: it cannot be told from one that had been waiting
below the page, which is the fault's own case with 26 unread threads. A thread known from the
previous page fires on a changed latest message, as before.

The floor may only move up over ground the source has seen. A page carries on from the one
before when it holds a thread unchanged since that page and every thread on it could be read,
or when it reaches no higher than the old floor. If it does not (more new mail than a page
between two looks, looks that failed in between, a thread on the page that could not be read),
the stretch between the old floor and the new one was never shown. The source keeps that
stretch as a gap, and a thread that turns up inside it is an event, as it would have been
without the floor. The gap shrinks from the top when the page comes back down into it, and a
second skipped stretch widens it up to the new floor. A page with more behind it on which no
thread could be read changes neither floor nor gap; when that is the first look, nothing counts
as new until a page can be read.

The floor and the gap are three numbers kept with the page's versions, per query and
connection. They go when the versions go: a new binding, a lost connection, a watch nobody
listens for. No threads beyond the page are remembered. No call is added, and no history cursor
is read or moved.

The router's one hour dedupe stays as it is. It absorbs an occurrence told twice; it was never
the place where a surfaced thread could be recognised.

## Consequences

- A thread that leaves the first page and returns unchanged, or surfaces from below the floor
  because others left, starts no run. Two surfaced threads still fire, as they did before: one
  whose date lies inside a gap, and one that could not be read at the look where it surfaced and
  whose date is above the floor of that look.
- A newer message from someone else still fires; the person's own still does not.
- A thread that enters a long query with a latest message at or under the floor never fires: a
  label put on last week's mail, when the label holds more than a page of newer threads. Before,
  it fired when it reached the first page. The same holds for a thread that enters between the
  old floor and a floor that moved up past it while the page carried on.
- A thread that leaves the query and enters it again above the floor (a mail marked unread
  again, a label put back) is new to the query and fires again, once the router's hour has
  passed.
- After a skipped stretch the source is as noisy as before inside the gap, and stays so until
  the page comes back down through it. A second skipped stretch also puts what lay between the
  two back into the gap.
- Mail that arrived while Holi was closed still does not fire; the first look is the baseline.

The rule rests on four things the Gmail API reference does not promise for threads:

- `threads.list` returns threads newest first. The reference says nothing about order (the
  guide promises it for `messages.list` only). If an old-dated thread is listed on the first
  page of a long query, it is silent where it used to fire.
- A thread's place in the list follows the same message its `date` is read from, the last in the
  thread. If the place follows the latest message the query matches, a surfaced thread with a
  newer draft or a reply the query does not match reads as above the floor and fires, as before.
- `threads.get` returns a thread's messages oldest first, which is how `date` picks the last
  one. If it does not, new mail in a thread that was not on the previous page can read as old
  and be missed. This is the one whose failure silences fresh mail.
- A `nextPageToken` means more threads follow. If a token comes with a page that ends the
  query, a thread that newly enters under the floor is silent where it would have fired.

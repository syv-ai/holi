# 0052: A mail trigger remembers threads and keeps its first floor

- Status: Rejected
- Date: 2026-12-22

The owner chose new messages only, without the timestamp assumptions below. This proposal was not adopted; [ADR 0055](0055-mail-triggers-use-message-added-history.md) records the replacement.

## Context

The Google plugin's `mail` trigger source (`src/plugins/google/main/triggers.ts`) reads a fresh
first page of up to 25 threads per query and connection every 5 minutes, while an approved
schedule listens. The first look after a start is the baseline and fires nothing. After it, a
thread is an event when the source takes it for new, and not when its latest message is the
person's own.

The source compared each page with the page before it and nothing else, so any thread that was
not on the previous page counted as new. When a query finds more threads than one page holds, a
thread comes onto the page without anything having happened to it whenever the threads above it
leave (read, archived, unlabelled). It was pushed off earlier, or it was under the page since
the baseline and never seen. Either way it started a run, each time it surfaced. With
`is:unread` and more than 25 unread threads, reading one mail started a run for an old one.

Two things have to be told apart from new mail: a thread the source has read before, and a
thread that was already in the query at the start, under the first page.

## Options considered

- Remember the threads read, and nothing else. It cannot know the threads that were under the
  page at the baseline, which is the reported case.
- A floor and nothing else: the latest-message time of the oldest thread on the baseline page,
  with never-seen threads at or under it kept quiet. It knows the threads under the first page
  and nothing about a thread that was read, pushed off and returns above the floor.
- A floor that follows the page, taken again at every look. Built first and dropped: when more
  new mail arrived between two looks than a page holds, the floor rose past threads that were
  never shown and they never fired.
- A floor that follows the page, with the stretch it skipped kept as a gap in which threads
  still fire. Built second and dropped: it still missed mail (a thread unreadable when it
  arrived, a thread sharing its time with the page's oldest, a first look that read nothing),
  fired the old page's own threads again after every burst, and took more rules to state than
  the fault deserved.
- Memory and the baseline floor together, the floor never moved.
- List the query's thread ids at the baseline (ids alone, up to 500 a call) and remember them.
  It would know the threads under the first page by id, so it would need neither the order of
  the list, nor the dates, nor a rule for equal times, for as far as the listing goes. Turned
  down for the extra calls at every baseline and a second bound beyond which the same question
  returns.
- Ask Gmail what was added: `users.history.list`. The mail readers already use it
  (`mail-sync.ts` reads every record type, labels added included; `mail-attention.ts` keeps a
  cursor in memory and asks for `messageAdded`), and `findQueryMatches` in `mail-sync.ts`
  already pages a query, up to 20 pages, to learn which threads it finds. It names new messages
  without any of the assumptions below. It is not used here for scope: it would be a second
  mechanism with its own cursor for a feature that is still hidden, and whether an event means
  "a new mail" or "a thread new to the query" is the owner's to settle. If it means a new mail
  only, history is the better mechanism and should replace this one.
- Dedupe longer in the automations router. The router hears what a source tells; it cannot tell
  a thread that surfaced from one that is new.

## Decision

Memory and the baseline floor.

The source remembers, per query and connection, the version (message count and latest-message
time) of every thread it has read, for as long as the watch lives, up to 5000 threads. Beyond
that it forgets the thread it read longest ago.

At the baseline look it also takes a floor: the latest-message time of the oldest thread it
could read on that page, when the page came with a `nextPageToken`. The time is the summary's
`date` (Gmail's `internalDate`, or the `Date` header where that is missing). The floor is never
moved afterwards. There is no floor when the baseline page came without a token, or when no
thread on it could be read or dated.

After the baseline, a thread on the page fires when its version is not the one remembered for
it. A thread the source does not remember fires too, unless its latest message is no newer than
the floor: then it is taken to have been under the first page at the start and is remembered
without an event. The comparison is "no newer than", so a thread never read and dated exactly
as the floor is quiet. That keeps a thread quiet that sat just under the first page with the
same time as its oldest, which bulk mail stamped in one second produces. Its cost is named
under the assumption about dates below.

A look that cannot read a thread changes nothing for it: what was remembered of it stays, so a
known thread is quiet when it is readable again unchanged, and a thread never read is judged
when it is first read. The one exception is the baseline look, as before: a thread unreadable
there is marked, and is quiet when it becomes readable. The mark lasts while the thread is still
listed and unreadable; once the thread is off the page it is a thread never read. A look that
fails changes nothing.

The memory and the floor go where the page memory went before: a new binding, a lost
connection, a watch nobody listens for, interest that lapsed. No call is added and no history
cursor is read or moved. The router's one hour dedupe stays as it is.

## Consequences

- A thread that leaves the first page and returns unchanged starts no run, and neither does one
  that surfaces from under the first page of the baseline.
- New mail fires once for its thread, whether the thread is remembered or not, when it is first
  read on the page, also after a burst pushed it under the page or a look could not read it.
  The person's own message still does not fire.
- **Open for the owner.** Two events the source told before are gone. A thread the source has
  read that leaves the query and comes back unchanged (a mail marked unread again, a label put
  back) no longer fires; it fires when it comes back with a new message. And a thread never read
  that enters a long query with a latest message at or under the floor (a snoozed mail coming
  back, one moved out of spam, a label put on mail older than the baseline page's oldest thread)
  does not fire on entering; it fires at its next change. A thread never read and dated above
  the floor still fires on entering the query. This reads the trigger as "when mail arrives";
  the choice is provisional until the owner confirms it. If returning threads should fire, the
  cheap part is a query that fits one page: without a token a thread missing from the page has
  left the query and can be forgotten, about three lines. With more than a page the source
  cannot tell "left the query" from "pushed off the page".
- The floor outlives the page it came from: when the query later ends on the page, a thread
  from under the floor is still quiet.
- Without a floor (the baseline page ended the query, or nothing on it could be read) every
  thread the source has not read fires once when it reaches the page, as before, and is
  remembered from then on.
- A thread forgotten for the bound is a thread never read when it returns: it fires once if it
  is dated above the floor and is quiet otherwise.
- A thread unreadable at the baseline that gets new mail before it is first read never fires
  for that mail. Before, it was as quiet at the first read, and fired late if the thread then
  happened to leave the page and return, through the repeat this change removes. It is rare (18
  looks in 157,500 generated sequences); matching the old behaviour would need a third piece of
  state.
- A thread that is listed but unreadable is not counted as read at that look. With about 5000
  other threads read in between it can be forgotten while still listed, and then fires when it
  is readable, if it is dated above the floor.
- Mail that arrived while Holi was closed still does not fire; the first look is the baseline.

The rule rests on these, none of which Gmail's API reference promises:

- At the baseline, `threads.list` listed the query newest first by the time the source reads,
  so every thread it did not show is no newer than the floor. The reference does not document
  the order. Where it fails, a thread that was under the page but dated above the floor fires
  once when it surfaces. Order is assumed at no other look.
- A new mail is dated later than the baseline floor. A new mail in a thread never read is quiet
  when it is dated at or under the floor; in a remembered thread it fires, because the version
  changed. Three ways it can be dated so. The reference says imported mail can take
  `internalDate` from its `Date` header. Mail Google accepted earlier and delivered late
  (released from quarantine) may keep the earlier time; that is unverified. And equal times:
  when the first look lands in the middle of a burst and its whole page shares one time, the
  rest of the burst is dated exactly as the floor and stays quiet, where it fired before.
- `threads.get` returns a thread's messages oldest first, which is how `date` picks the last
  one. If it does not, a remembered thread still fires on new mail (its count changed), and a
  thread never read can read as older than it is and be quiet under the floor.
- A thread's place in the list follows the message its `date` is read from. If the place
  follows another message (the latest the query matches), a thread under the first page with a
  newer draft or reply reads as above the floor and fires once when it surfaces.
- A `nextPageToken` at the baseline means the query goes on. If a token comes with a page that
  ends the query, a floor is kept that was not needed, and a thread never read that enters
  under it is quiet. If a longer query comes without a token, there is no floor.

Every failure towards silence in this list concerns a thread the source has never read and that
is dated at or under the baseline floor. A thread it remembers fires on any change of version,
unless the latest message is the person's own.

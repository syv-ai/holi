# 0045: One conference in two link forms

- Status: Proposed
- Date: 2026-12-20

## Context

Mail RSVP answers a Calendar copy only when that copy is the revision the mail
describes, and the meeting link is one of the details compared: a mail whose link differs
from Calendar's must not be answered as if it were current.

Seen on a real Teams invitation from Outlook, opened in Holi's Mail: the card refused with
"Calendar has different details for this meeting than this email". Every check passed
but the link. The mail carries Teams' long join link
(`https://teams.microsoft.com/l/meetup-join/…?context=…`) in its description. Google's
copy of the event keeps that same long link, character for character, in its own
description, but its structured conference (`conferenceData`) holds Teams' short form of
the same meeting (`https://teams.microsoft.com/meet/<id>?p=<code>`). Holi compared the mail
with the structured link alone, so the meeting never matched. The guest-list rule in
[ADR 0042](0042-organizer-free-invitation-guest-lists.md) does not reach this thread.

The short form is not a link Holi recognizes as a conference, so for **Join meeting**
Holi already uses the link in the event's text, the long one.

## Options considered

- The mail's link matches when it equals Calendar's structured link, or, when that
  structured link is Teams' short meeting form or absent, the first recognized conference
  link in the event's description (or location). Both are links Calendar itself holds for
  the event, and the second is the one Join already opens for a Teams short-link event.
- The same, with any unrecognized structured link letting the description vouch: a
  Webex or other add-on room would then be matched by whatever Teams or Zoom link its
  text carries. Wrongly answering a mail is worse than refusing it, and the only
  evidence of two forms is Teams.
- Teach Holi that a Teams short link and a long link name the same meeting: there is no
  documented mapping between the two forms (the short one carries a numeric meeting ID
  and passcode, the long one a thread ID), so it would be a guess.
- Accept any recognized link found anywhere in the event's description: an old link left
  further down the text would then vouch for a mail that carries it.
- Drop the link from the comparison: the sequence and the other fields usually move with
  a new room, but not always, and the check is there for the case they do not.

## Decision

One rule decides whether the mail's link is the event's conference, and every comparison
between a mail and a Calendar copy uses it: the first check on a single event, the proof
that a same-sequence update reached Calendar, and whether a series master newer than the
mail changed its room. The mail's link matches Calendar's structured link, or the first
recognized conference link in the event's description or location when the structured
link is absent or Teams' short meeting form (`https://teams.microsoft.com/meet/<digits>`).
The short form stays unrecognized as a conference link, so Join keeps opening the long
one. When the structured link is anything else, the description does not count, and a
description is read only for its first recognized conference link.

Comparisons between two Calendar copies (the stored proof of a written response, and
whether an occurrence followed its newer master's room) take each copy's link the same
way: the structured link, else the first link in its text. The occurrence check used to
compare the occurrence's structured link with the master's text link, which never agree
for Teams; it now compares like with like. One case became stricter: a master with only
an unrecognized structured link and no link in its text used to count as having no room,
so any occurrence passed; now its room counts, and an occurrence in another room is not
offered.

## Consequences

Verified on the real thread: the single-event check, in a development build carrying the
one-line precursor of this rule (the mail's link may also equal the link in the event's
text), turned the refusal into Accept, Maybe and Decline. Not verified against Google: the
same-sequence update and series paths, which rest on tests only, and the shape of
`conferenceData` for Teams events beyond that one thread.

A mail whose link is in neither place is still refused, as is one whose link Calendar
keeps only in its text beside a recognized or non-Teams structured room, or second in its
text. The remaining gap is now reachable only for Teams short-link events: a Calendar copy
whose description still carries an old link first would match a mail with that old link at
the same sequence. The sequence check comes first, and an organizer's update is expected
to replace the description (not verified), so this needs a copy Calendar never updated at
an unchanged sequence; it is accepted as the cost of the rule. See
[Google](../features/google.md).

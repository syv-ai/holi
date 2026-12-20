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

- The mail's link matches when it equals Calendar's structured link, or the link Holi
  reads as the event's conference: the structured link when it is a recognized
  conference URL, otherwise the first recognized conference link in the event's
  description (or location). Nothing new is trusted; both are links Calendar itself
  holds for the event, and the second is the one Join already opens.
- Teach Holi that a Teams short link and a long link name the same meeting: there is no
  documented mapping between the two forms (the short one carries a numeric meeting ID
  and passcode, the long one a thread ID), so it would be a guess.
- Accept any recognized link found anywhere in the event's description: an old link left
  further down the text would then vouch for a mail that carries it.
- Drop the link from the comparison: the sequence and the other fields usually move with
  a new room, but not always, and the check is there for the case they do not.

## Decision

One rule decides whether the mail's link is the event's conference, and every
comparison between a mail and a Calendar copy uses it: the first check on a single
event, the proof that a same-sequence update reached Calendar, and a series occurrence
that followed its organizer's newer master. A comparison between two Calendar copies
(an occurrence and its master, and the stored proof of a written response) compares like
with like and is unchanged.

The rule does not widen past those two links. When the structured link is a recognized
conference URL, a different link in the description does not count, so an old link left in
the text cannot vouch for a stale mail; a description is read only for its first
recognized conference link.

## Consequences

The real Teams thread offers Accept, Maybe and Decline (checked in a development build on
that thread). A mail whose link is in neither place is still refused, and so is one whose
link Calendar keeps only in its text beside a recognized structured room. A Calendar copy
whose description still carries an old link first, with an unrecognized structured link,
would match a mail with that old link at the same sequence. The sequence check comes
first, and an organizer's update is expected to replace the description (not verified),
so this needs a copy Calendar never updated at an unchanged sequence; it is accepted as
the cost of the rule. See [Google](../features/google.md).

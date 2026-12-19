# 0042: Organizer-free guest lists for invitation revisions

- Status: Accepted
- Date: 2026-12-20

## Context

Mail RSVP answers a Calendar copy only when that copy is the revision the mail
describes. `SEQUENCE` orders most revisions. When two mails share a sequence, Holi
requires Calendar to show every detail that changed between them, the guest list
included, so a response never lands on a copy that has not received the newer mail.

Exchange's calendar protocol lets an update leave the meeting's sequence alone. It
defines a significant change as a new start, end or recurrence ([MS-OXOCAL] 3.1.4.7.3.1);
with none and guests added, the client may send the update to the new guests only
(3.1.4.7.3.4), and an update not sent to everyone does not change the meeting's
sequence (3.1.5.4). That Outlook also keeps the sequence for a guest-only update sent
to everyone is inferred, not confirmed against a captured mail. Outlook's `ATTENDEE` lines
leave the organizer out, who is only the `ORGANIZER`. Google Calendar marks an
organizer among an event's guests (`attendees[].organizer`). RFC 5545 lets an organizer be listed as an attendee or not.
So for every Teams or Outlook update that only added guests, Calendar's guest list
never equalled the mail's, and the card said Calendar did not match the invitation,
with no RSVP. That Google lists the organizer of an external invitation as a guest is
inferred from Google's own invitations and its API, and the shape of Outlook's
`ATTENDEE` lines from Exchange exports, neither from a captured Teams mail.

[MS-OXOCAL]: https://learn.microsoft.com/en-us/openspecs/exchange_server_protocols/ms-oxocal/

## Options considered

- Compare the lists without the organizer's address on either side: keeps the proof
  that Calendar has the newer guest list, and only ignores the one address whose
  presence is a writer's convention.
- Drop the guest list from the proof: a guest-only change does not alter what the
  person agrees to, but the proof then cannot tell Calendar processed the newer mail,
  and a later field Holi starts reading would inherit that gap.
- Leave the check and tell the person to answer in Google Calendar: keeps today's
  strictness and leaves every Outlook guest update unanswerable in Holi.

## Decision

The guest-list proof matches when Calendar's list equals the mail's exactly, or when
the two are equal once the mail's organizer is removed from both. Stored evidence is
unchanged. Every other same-sequence proof, the sequence order and identity checks
(UID, recurrence ID, organizer, the person's place on the event) stay as they were.

When Calendar holds a higher sequence than the mail, the card already shows
Calendar's details and answers that copy; it now says the meeting changed after the
email, so the person knows the time they accept is not the one in the mail.

## Consequences

Outlook and Teams guest updates verify once Calendar has the new guests. A Calendar
copy still on the older guest list still blocks RSVP, with Retry. If Google stored an
external invitation's guests differently in another way (a room, an alias), the proof
would still fail; that needs a real Teams invitation to check. See
[Google](../features/google.md).

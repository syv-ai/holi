# 0042: Organizer-free guest lists for invitation revisions

- Status: Proposed
- Date: 2026-12-20

## Context

Mail RSVP answers a Calendar copy only when that copy is the revision the mail
describes. `SEQUENCE` orders most revisions. When two mails share a sequence, Holi
requires Calendar to show every detail that changed between them, the guest list
included, so a response never lands on a copy that has not received the newer mail.

What is documented: Exchange's calendar protocol lets an update leave the meeting's
sequence alone. It defines a significant change as a new start, end or recurrence
([MS-OXOCAL] 3.1.4.7.3.1); with none and guests added, the client may send the update
to the new guests only (3.1.4.7.3.4), and an update not sent to everyone does not
change the meeting's sequence (3.1.5.4). Google Calendar can mark the organizer among
an event's guests (`attendees[].organizer`). RFC 5545 lets an organizer be listed as
an attendee or not.

What is inferred, not seen in a real Teams mail: that Outlook keeps the sequence for a
guest-only update sent to everyone; that Outlook's `ATTENDEE` lines leave the organizer
out; and that Google lists the organizer of an imported Outlook invitation as a guest.
If all three hold, Calendar's guest list can never equal the mail's after a guest-only
Outlook update, and the card would refuse with "The Calendar details do not match this
revision of the invitation" and no RSVP. The reported Teams thread, checked later, failed on
its meeting link instead, not its guest list
([ADR 0045](0045-one-conference-in-two-link-forms.md)).

When the check fails for any reason, the card had no way forward but Retry, though
Holi had found the person's event in Calendar.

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

For the refusal that remains: link to Google Calendar's event page (Mail keeps Google
event pages out of its shortcuts), only reword the refusal, or open the event in
Holi's own Calendar, whose event card already answers invitations.

## Decision

The guest-list proof matches when Calendar's list equals the mail's exactly, or when
the two are equal once the mail's organizer is removed from both. A Calendar list with
any other extra or missing guest still fails. Stored evidence is unchanged. Every other
same-sequence proof, the sequence order and the identity checks (UID, recurrence ID,
organizer, the person's place on the event) stay as they were.

When Calendar holds a higher sequence than the mail, the card already shows Calendar's
details and answers that copy; it now says the meeting changed after the email.

When Holi found the person's event and it passed the identity checks but its details
do not match the mail, the card keeps refusing to answer from the mail and offers
**Respond in Calendar**. It opens the event's card in Holi's Calendar through the same
request a reminder notification uses (calendar, event ID, start, the account and its
binding), so the person sees Calendar's current details before answering. A series is
left out: its master is not an event the Calendar view lists.

## Consequences

Outlook and Teams guest updates verify once Calendar has the new guests, and a mail
Calendar disagrees with is no longer a dead end. A Calendar copy still on an older
guest list still blocks RSVP from the mail. If Google stores an external invitation's
guests differently in another way (a room, an alias), the proof still fails, but the
person can answer in Calendar. Whether the inferred vendor behaviour holds needs a real
Teams invitation; until then this record stays Proposed. See
[Google](../features/google.md).

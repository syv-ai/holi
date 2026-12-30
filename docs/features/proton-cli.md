# Proton

Proton is an optional connection for the active vault. Install the compatible
[proton-cli 5.11.0 release](https://github.com/roman-16/proton-cli/releases/tag/v5.11.0)
from its tagged release page; Holi does not download it. In Settings → Connections,
choose **Connect Proton** and scan the displayed QR with a Proton app that is already
signed in. To connect, Holi runs `account login --qr`, using an isolated generated profile.
It does not ask for a password, open a browser, expose a terminal or reveal the CLI
transcript. The QR expires after nine minutes; canceling or disabling Proton stops the
attempt. Missing or incompatible CLI installations and failed approvals can be retried
manually.

One verified Proton identity covers mail, calendar and contacts in the vault. Holi
replaces those observed bindings and the verified grant together; canceling before the
registry commit leaves the prior connection unchanged. If the bindings are incomplete or
mixed, Settings offers repair. Disconnect removes the observed group in one action and
does not sign out or revoke a Proton session. Holi exposes no arbitrary CLI command or
Pass integration.

## Mail

Select the connected Proton account in the shared Mail view. Google is not required.
Proton supports folders, labels, search, conversation and message reads, common triage
actions, composing, replying, forwarding and saving drafts. Forwarded attachments are
limited to 20 files and 25 MiB. The shared CLI can replace plaintext draft recipients,
subject and body with `holi mail draft-update` while keeping existing attachments. Edit
HTML drafts in Proton Mail. Send saved drafts there too: the CLI cannot bind a send
to the version Holi reviewed. In Holi, send directly from Compose or Reply.

Holi does not retry an unconfirmed send or route it through another provider. Check Sent
or Drafts in Proton Mail before trying again. Proton does not expose a Gmail-style history
cursor here.

## Calendar

Select the Proton account in Calendar. Google is not required. Holi reads private
calendars, keeps all-day dates separate from timed events, and displays moved recurring
occurrences on their new dates. A shared calendar without edit permission stays read-only.

Create, edit or delete personal events on writable calendars. Holi supports device and
email reminders, inviting guests when creating an event, and responding to a non-recurring
invitation when it matches the connected address. A change to one recurring occurrence
targets its original slot, not the series. Use Proton Calendar for whole-series changes,
changing the time type of a recurring occurrence, editing or deleting events with guests,
and recurring invitations. The CLI reports a recorded response, not email delivery.

Before editing, Holi checks that the currently loaded event still matches the reviewed
version. Proton does not offer a conditional calendar write, so this does not lock the
event against simultaneous edits. If a change is unconfirmed, check Proton before trying
again. Disabling Proton withdraws its operations; Holi does not fall back to another
provider.

## Contacts

Mail and Calendar recipient fields can use recipient suggestions from the explicitly
connected Proton profile, including when Google is off. A search sends a bounded, nonblank
keyword to the fixed `contacts list` command and asks only for page zero with a bounded
limit. Holi never invokes `contacts export`, asks for an unfiltered listing, or pages
through the address book. proton-cli 5.11.0 internally decrypts the whole address book
before filtering; Holi parses only names and email addresses and retains no contact data.
The CLI matches a contact's primary name or email, not aliases, so a search matching only
an alias may have no result. For a matching row, Holi offers its valid aliases and keeps
different addresses for people with the same name. Empty searches are not sent, canceled
or stale results are discarded, and failed lookup never routes through another provider;
manual recipient entry remains available.

See the [plugin architecture](../architecture.md#plugins) and
[ADR 0116](../adr/0116-proton-cli-profile-adapter.md) and
[ADR 0117](../adr/0117-proton-calendar-reads.md).

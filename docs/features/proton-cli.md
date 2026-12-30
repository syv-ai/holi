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

Proton calendars are available independently of Google. Holi lists calendars with their
write permission and reads events in the requested date range using bounded, zero-based
pages. The CLI's date bounds include both endpoint days and return events overlapping
the range. A moved recurring occurrence keeps its master event and original occurrence
identity; skipped or unreadable events make the page incomplete instead of silently
claiming a complete result. Event creation and changes are not registered yet. Contacts
fetching is not registered.

See the [plugin architecture](../architecture.md#plugins) and
[ADR 0116](../adr/0116-proton-cli-profile-adapter.md) and
[ADR 0117](../adr/0117-proton-calendar-reads.md).

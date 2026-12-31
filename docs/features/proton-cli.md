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
does not sign out or revoke a Proton session. After each profile command exits, Holi tries to
remove only the generated profile's plaintext completion file. It leaves the session,
other profiles and any encrypted indexes alone. The CLI can still write plaintext during
a command, and a crash, unsafe cache path or filesystem error can leave the file behind.
To revoke access, revoke the specific session in Proton. Holi exposes no arbitrary CLI
command or Pass integration.

## Mail

Select the connected Proton account in the shared Mail view. Google is not required.
Proton supports folders, labels, search, conversation and message reads, common triage
actions, composing, replying, forwarding and saving drafts. Forwarded attachments are
limited to 20 files and 25 MiB. The shared CLI can replace plaintext draft recipients,
subject and body with `holi mail draft-update` while keeping existing attachments. Edit
HTML drafts in Proton Mail. Send saved drafts there too: the CLI cannot bind a send
to the version Holi reviewed. In Holi, send directly from Compose or Reply.

Holi pins a reply to the message shown at compose time and checks the CLI's dry-run sender,
subject and To, Cc and Bcc groups against the outgoing message. Compose pins the connected
address; Reply keeps the address resolved by Proton for that message, including aliases. It requires the same account's
Contacts binding when sending, and keeps Proton's recipient security checks intact. Mail
message reads use dry-run to prevent invitation updates and require the same account's
Calendar binding: 5.11.0 can still inspect Calendar when reading an invitation reply. The
session itself is not restricted to individual services by Proton.

Before dispatch Holi stores a digest in its encrypted local provider state. With no valid
receipt, Holi refuses an identical submission even after restarting or reapproving that
connection. Check Sent or Drafts in Proton Mail and resolve any uncertainty there. Holi
never replays an unconfirmed send or tries another provider. Proton does not expose an
atomic reviewed-draft send, an idempotency key, or a query for a dispatch outcome.

## Calendar

Select the Proton account in Calendar. Google is not required. Holi reads private
calendars, keeps all-day dates separate from timed events, and displays moved recurring
occurrences on their new dates. A shared calendar without edit permission stays read-only.

Create, edit or delete personal events on writable calendars. Holi supports device and
email reminders. A change to one recurring occurrence targets its original slot, not the
series. Use Proton Calendar for whole-series changes, changing the time type of a recurring
occurrence, events with guests, and invitation replies. Holi does not invoke Calendar
commands that are known to send invitations or replies through Mail without its normal
recipient security lookups.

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
before filtering and can temporarily write completion metadata for the matching rows.
Holi uses only names and email addresses and does not cache them. The CLI searches contact
names and primary email addresses. Matching contacts include their aliases, but a search
for an alias alone may return no result. Different addresses stay distinct even for
people with the same name. Holi skips empty searches and discards stale results. A new
search on the same connection cancels the previous one. If lookup fails, enter the address
manually; Holi does not try another provider.

## Freshness and recovery

Visible Proton Mail and Calendar views reread the current mail page or calendar range
about a minute after an automatic refresh finishes. Successful results replace the
previous results, so remote edits and deletes appear without reopening the view. Mail
refresh starts at the first page; load more to see older results. Calendar refresh stops
after 12 event-page reads; narrow the range or reopen it for a larger read. This is not
push sync, an offline store, or a full account mirror. Contact suggestions stay on demand.

A changed page total, duplicate item or incomplete result is not proof of deletion. If a
read fails, previously loaded content stays visible in the same view, marked stale. Manual
and automatic calls on a throttled binding honor the two-minute fallback cooldown.
Automatic retries slow down after failures. Equal-total replacements may still go unnoticed
until the next read: numbered pages do not provide a stable snapshot.

A refresh uses six CLI processes for a Mail page, nine with a selected thread, or at most
39 for a 12-page Calendar round, including version and identity checks. Dedicated signed-out
macOS arm64 measurements (30 launches each) returned in about 17–18 ms at the median and
22–23 ms at the 95th percentile. This measures startup and signed-out rejection, not live
network time, decryption or Proton's allowed polling rate. Restarting does not restore mail or events from disk. If Proton
reports that the session has ended, approve it again in **Settings → Connections**.
Reapproving the same Proton identity restores the selected connection. Another account
is not selected automatically. Disabling Proton stops its operations and automatic
refresh. Holi never replays a queued send, draft, or calendar edit.

## Upstream requirements

[Issue #2440](https://github.com/syv-ai/holi/issues/2440) tracks the guarantees that
5.11.0 cannot provide:

- Service-scoped access: signature-verifying Mail reads that do not inspect or update
  Calendar, and service-scoped recipient security lookups that still honor trusted keys
  and encryption preferences.
- Conditional dispatch: compare the reviewed draft revision at send time, with an
  idempotency key and a way to query the outcome after losing the response.
- A completion-cache opt-out, stable pagination or change cursors, and a structured
  retry interval for throttling.

The [dedicated-account measurements in #1578](https://github.com/syv-ai/holi/issues/1578)
cover single operations, not sustained refresh or concurrent draft edits. Verify those
on dedicated accounts once the required upstream interfaces are available.

See the [plugin architecture](../architecture.md#plugins) and ADRs
[0116](../adr/0116-proton-cli-profile-adapter.md),
[0117](../adr/0117-proton-calendar-reads.md),
[0118](../adr/0118-proton-foreground-refresh.md), and
[0119](../adr/0119-proton-send-recovery.md).

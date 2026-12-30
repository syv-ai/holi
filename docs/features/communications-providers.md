# Mail, Calendar and Contacts providers

Holi keeps Mail, Calendar and Contacts selections separate. Use Gmail for Mail, a
private Proton calendar for Calendar and a CardDAV book for recipient suggestions, for
example. Holi does not fall back to another account when a provider is unavailable.

## Connect from a clean profile

Open a vault in Holi. Under **Settings → Plugins**, Google defaults to on; **Proton CLI**
and **Open Standards** default to off. Enabling a plugin does not connect an account.
Enable a provider for the vault first. A machine-local override can turn it off on
this machine, but cannot turn on a provider the vault has disabled. Set up connections
on each machine that needs them; syncing the vault does not sync credentials.

- **Google:** Open **Settings → Connections** and connect Google. The shipped OAuth
  client only accepts syv.ai Workspace accounts. For other accounts, set up your own
  [Desktop app OAuth client](google.md#how-it-works) first. Grants stay in encrypted
  local storage. An upgrade keeps the existing vault links and issuing OAuth clients;
  it does not require new consent. Existing plugin opt-outs still apply.
- **Proton:** Install [proton-cli 5.11.0](proton-cli.md) where Holi can find it, enable the
  plugin, then choose **Settings → Connections → Proton CLI → Connect Proton**. Approve
  the QR code in a signed-in Proton app. No Bridge or public calendar feed is needed.
  The CLI owns the session in an isolated profile. Holi does not store a Proton password.
  Disconnecting in Holi does not revoke the session or remove local CLI data.
- **Open Standards:** Enable the plugin and open **Settings → Connections → Open
  Standards**. Enter your username and select at least one service to connect. Enable
  JMAP and/or DAV on your server; IMAP and SMTP are not substitutes. Enter a server HTTPS
  URL for discovery, or provide an explicit HTTPS endpoint for each selected service.
  Copy a dedicated app password, choose **Discover and connect**, and verify the listed
  origins before allowing Holi to read it from the clipboard. Clear the clipboard afterward.
  Holi stores the credential in encrypted local storage. A failure for one service does
  not undo a successful connection for another. Revoke the app password at the server if
  it should no longer grant access.

Use the account chooser in Mail or Calendar, and select the contact source separately
for recipient suggestions. In an open vault, `holi mail accounts --json`,
`holi calendar accounts --json` and `holi contacts accounts --json` list the IDs.
Use both IDs to target an account explicitly, for example:

```sh
holi mail search --provider proton --account ACCOUNT_ID --query 'receipt' --json
```

Do not put tokens, app passwords, QR codes or private content in shared vault files,
command logs or recordings. Agent sends require explicit consent.

## Capability matrix

**Fixture** means a Holi adapter was exercised against a controlled substitute, not the
live provider. **Server** means testing against isolated Stalwart 0.15.5 with two local
users and no external mail delivery, not against every JMAP or DAV implementation.

| Capability | Google                                                                                                                                                             | Proton CLI 5.11.0                                                                                                                                                             | Open Standards / Stalwart 0.15.5                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mail       | **Fixture:** Gmail folders, labels, threads, drafts and triage; history checkpoints for catch-up.                                                                  | **Fixture:** Folders, threads, triage, compose and drafts. No history cursor or sending saved drafts through Holi.                                                            | **Server:** JMAP send and inbox delivery between local users. No IMAP/SMTP adapter.                                                                      |
| Calendar   | **Fixture:** Paged events and personal writes with matching permissions. No guest invitations or individual recurring-exception writes through the shared adapter. | **Fixture:** Private calendars, personal edits and moved occurrences. Read-only calendars stay read-only. No whole-series edits, guest changes or invitation replies in Holi. | **Server:** CalDAV all-day event creation, update and reread after restart. Guest scheduling and recurring writes are not covered by the Stalwart check. |
| Contacts   | **Fixture:** People saved and other contacts are separate books with their corresponding grants.                                                                   | **Fixture:** Bounded name and primary-email search for recipient suggestions. No full listing or export in Holi.                                                              | **Server:** CardDAV reads and updates made by another client; books stay scoped to the connected account.                                                |
| Recovery   | **Fixture:** Legacy grant and client restoration, reconnect and mail catch-up.                                                                                     | **Fixture:** Visible Mail/Calendar refresh, stale data, expiry and same-identity reapproval. No disk restore or automatic write replay.                                       | **Server:** Restart, account-password rotation, revocation and reconnect without affecting the second account.                                           |

Google's Gmail catch-up uses history and relists if the checkpoint expires. Visible
Proton Mail and Calendar check about once a minute, with bounded reads; Contacts is on
demand. Open Standards fetches from the selected service; refresh or reopen the view to
get current data. Do not assume each provider has push or a full offline mirror.

If a credential is refused, reconnect the same account under **Connections**. Retry
transient reads when online. If the outcome of a send or edit is uncertain, check Sent,
Drafts or the calendar at the original provider before trying again. Do not switch
providers to retry. See the [Proton limits](proton-cli.md#freshness-and-recovery).

## Release checks

Use a throwaway Holi profile and synthetic items. Record the build and provider versions,
which endpoints were fixtures, and unverified cases. No fixture login counts as live
consent. Test both desktop actions and the CLI account lists and explicit account reads.

| Vault configuration | Expected result                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fresh defaults      | Only Google is enabled; no account yet. No Proton discovery/process or Open Standards requests.                                                                                                  |
| Google only         | Upgrade retains the prior grant, client, vault connection and opt-outs. Legacy Google CLI remains scoped to its vault.                                                                           |
| Proton only         | Mail, Calendar and suggestions work without Google or Open Standards.                                                                                                                            |
| Open Standards only | JMAP, CalDAV and CardDAV work without Google or Proton.                                                                                                                                          |
| Mixed               | Choose independent sources for Mail, Calendar and Contacts. Open a thread and an event, check suggestions, and pass explicit account IDs to the CLI. A disabled target is refused, not replaced. |
| All off             | The vault opens after restart but no provider jobs, requests or subprocesses start. Re-enable one plugin: previous connections return without enabling the other two or losing local overrides.  |

From the repository root:

```sh
pnpm --filter @holi/desktop exec vitest run \
  src/plugins/communications/test src/plugins/proton/test \
  src/plugins/google/test/provider- src/plugins/google/test/google-provider-registration \
  src/plugins/google/test/google-client-store-upgrade src/plugins/open-standards/test \
  test/provider-accounts test/provider-sync test/plugin-host test/upgrade-providers
HOLI_STALWART_TEST=1 pnpm --filter @holi/desktop exec vitest run \
  test/stalwart.integration.test.ts
```

The Stalwart test provisions and removes its own Docker container. It uses a pinned
0.15.5 image, throwaway credentials and a loopback HTTPS bridge. The checks do not cover
live Google consent or external delivery, dedicated app-password issuance and rotation, live cross-provider switching, or live Proton
refresh latency, two-client convergence and rate limiting.

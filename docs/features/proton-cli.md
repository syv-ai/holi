# Proton

Proton is an optional connection for the active vault. Install the compatible
[proton-cli 5.11.0 release](https://github.com/roman-16/proton-cli/releases/tag/v5.11.0)
from its tagged release page; Holi does not download it. In Settings → Connections,
choose **Connect Proton** and scan the displayed QR with a Proton app that is already
signed in. Holi runs only `account login --qr`, using an isolated generated profile.
It does not ask for a password, open a browser, expose a terminal or reveal the CLI
transcript. The QR expires after nine minutes; canceling or disabling Proton stops the
attempt. Missing or incompatible CLI installations and failed approvals can be retried
manually.

One verified Proton identity covers mail, calendar and contacts in the vault. Holi
replaces those observed bindings and the verified grant together; canceling before the
registry commit leaves the prior connection unchanged. If the bindings are incomplete or
mixed, Settings offers repair. Disconnect removes the observed group in one action and
does not sign out or revoke a Proton session. Holi exposes no arbitrary CLI command or
Pass integration. Actual mail, calendar and contacts fetching is not part of this
connection.

See the [plugin architecture](../architecture.md#plugins) and
[ADR 0116](../adr/0116-proton-cli-profile-adapter.md).

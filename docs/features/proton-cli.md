# Proton CLI

Proton CLI is an optional, independent plugin. It does not depend on Google and is
not a mail, calendar, contacts or Pass integration. Those service implementations
are separate work.

## Connect one profile

Enable Proton CLI in Settings → Plugins. Install the exact compatible
[proton-cli 5.11.0 release](https://github.com/roman-16/proton-cli/releases/tag/v5.11.0),
then create and sign in to a dedicated profile in your own terminal:

```sh
proton-cli --profile work account login
```

In Settings → Connections → Proton CLI, enter `work`, choose the service kinds to bind
in the active vault, and choose **Connect profile**. Holi checks the installed version and
asks that explicit profile for its account identity. It does not list profiles, inspect
another profile, run login, open a browser or store CLI credentials. The verified identity
is kept in the host-owned encrypted provider account registry, keyed by account ID and
profile; service bindings are independent per vault.

The supported read is `account get` using JSON output, no logging and no interactive
input. Main verifies the response belongs to the selected profile, has a valid unlocked
session, and contains only the account identity fields Holi uses. Malformed output,
expired sessions, missing or incompatible CLI versions and timeouts are recoverable:
follow the message, fix the installation or sign-in in your terminal, and retry.

Disconnect removes only the selected service binding in the active vault, comparing its
observed binding ID before unlinking. It does not call Proton logout or revoke a session
and cannot affect another profile. Turning the plugin off leaves the
CLI profile and session untouched; no new process starts while disabled. Holi exposes no
arbitrary shell, raw API, Pass, or unrelated Proton commands.

See the [plugin architecture](../architecture.md#plugins) and
[ADR 0116](../adr/0116-proton-cli-profile-adapter.md).

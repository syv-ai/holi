# 0008: Scope community sidebar servers and agent delegation separately

- Status: Accepted
- Date: 2026-12-10

## Context

Community plugins run as external processes, not code inside Holi. A plugin that offers a whole
app needs a sidebar destination without inventing a vault file. Some such apps also need the
configured agent to produce vault content while their tab is closed. Installation consent
authorizes running plugin code, not autonomous prompts, provider usage or transmission of vault
data. The existing CLI credentials identify a vault or the machine, not a particular plugin.

## Options considered

- Load third-party renderer or agent code into Holi, losing the existing process boundary.
- Give frames a generic agent bridge or reuse a vault CLI credential, broadening authority and
  making a caller-supplied plugin ID stand in for authentication.
- Launch independent agent subprocesses, duplicating providers, permissions and session status.
- Extend the existing server supervisor and agent capabilities, with separate approval and a
  backend-only credential for each admitted serve generation.

## Decision

Use the existing community supervisor for file and sidebar servers, with distinct identities.
Resolve dynamic sidebar apps through the renderer plugin seam, retain their view identity and
use bundled icon names. No third-party module loads in the renderer or main.

Require a purpose-specific machine-private delegation grant for each vault, installation and
manifest/pin snapshot, static rule declaration and configured provider. Development folders
require this approval too. Prior code-consent records never imply delegation rights. A separate
grant store avoids changing the meaning of the existing per-commit code-consent format.

The main-process plugin owns a private route lease on the existing loopback bridge. Only the
approved serve process receives its URL and high-entropy header credential. The route rejects
browser Origin requests and cannot authenticate the CLI. Its operations are start, list and stop
for that exact plugin owner; no request chooses a vault, provider or additional permissions.
Delegate to existing agent capabilities: explicit Claude Code or Pi launch, or Codex jobs, with
normal native permission handling and ordinary visible session status. Unsupported providers
are refused rather than silently replaced. Pi does not enforce the declared allow rules, and
its approval must disclose this limitation.

Closing a server revokes its route, not its owned runs. Approval revocation, provider or
declaration changes, disabling the plugin, installation replacement and vault removal revoke
admission and join pending launches and owned sessions. Installation reservations span this
drain, but the owner FIFO does not await provider receipts. A late successful launch is stopped.
Failed teardown remains a failure and prevents replacement instead of being treated as absence.

## Consequences

Plugins can supply whole-app destinations and request background work without a parallel agent
runtime or privileged iframe API. Result files remain the portable contract; no common transcript
API is promised. There are two independent approvals and more lifecycle tests to maintain.
Credentials and grants stay outside the vault. This is scoped authority for supported interfaces,
not an OS sandbox: approved community code already has the person's machine permissions.

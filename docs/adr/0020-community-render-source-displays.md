# 0020: Bind community source displays to owned subscription receipts

- Status: Accepted
- Date: 2026-12-12

## Context

A community file server can load successfully without having rendered its current entry.
Marking its iframe load as read would acknowledge missing, failed or stale content, and
folder-backed documents must not acknowledge their siblings. Community processes are
already consented executable code with the person's machine permissions.

## Options considered

- Treat iframe load or server readiness as display proof: neither identifies rendered
  source bytes.
- Give the iframe a subscription capability or receipt: unnecessarily grants authority
  and exposes personal host state.
- Require an opt-in producer assertion, correlated to the current frame, and keep source
  capture, receipts and their revocable ownership in Holi.

## Decision

Advertise a self-contained browser ES module through `HOLI_RENDER_BRIDGE_SCRIPT`, beside
and independent of the existing Vim-hint script. Its `createRenderSourceReporter` factory
reports pending, installed and failed render generations. The same browser-safe module
owns report grammar for the producer and host parser. Version-one handshake correlation
contains a fresh nonce and frame generation; reports add a positive render generation,
status and, only for installed content, a lowercase SHA-256 entry fingerprint.

Authenticate the current iframe window and exact loopback origin before parsing reports.
The producer accepts handshakes only from its parent and replies to that parent's origin
(`*` for an opaque parent), replaying its latest state on a new handshake. Standalone
operation is inert. Correlation values are not credentials. The assertion comes from
consented producer code, not operating-system attestation, a proof of pixels or an iframe
security sandbox against that already trusted process.

Only a current explicitly visible file frame can admit a display. Sidebar servers,
iframe load, readiness and missing reporters never acknowledge content. Main derives the
entry through `servedFile` and revalidates the acquired file-server lease's authorization.
The live guard closes over that exact supervisor instance, not its key or reusable port.
Lease release revokes display evidence before waiting for process cleanup, without losing
failed-cleanup retry ownership.

Main issues the existing core subscription display owner. Its guard composes frame
retirement with the exact server lease; core additionally owns activation, displayed
vault, window and account currency. The renderer captures through
`subscriptions.fingerprintForDisplay` with that owner token, compares the producer's
fingerprint, rechecks currency and consumes the existing receipt through
`acknowledgeDisplay`. Only the served entry is acknowledged, and the existing unread
store is refreshed. There is no second seen-state writer.

Pending, failed, malformed, conflicting or regressing reports retire evidence. Visibility,
inertness, locks, upgrades, target/frame/account/vault changes and community policy
refreshes also retire it. Ordered plugin-message retirement invalidates synchronously at
message ingress, before asynchronous admission or receipt publication can complete.
Retired admission identities remain retired for the activation, including when retirement
arrives before admission begins. Core ownership remains effective through asynchronous
seen-state publication.

## Consequences

Producers must explicitly integrate source reporting; older plugins remain unread rather
than inventing success. No receipt, owner token, account, capability client or personal
host data crosses into the iframe. The production asset is shipped through Electron's
existing unpacked asset mechanism, not a development-only server route. Existing hints,
process supervision, shared/background sidebar leases and origin ownership are unchanged.

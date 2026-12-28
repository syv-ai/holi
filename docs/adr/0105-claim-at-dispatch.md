# 0105: Claim scheduled mail at dispatch

- Status: Accepted
- Date: 2026-12-28

## Context

[ADR 0046](0046-machine-local-scheduled-send.md) treats a surviving sending record as
possible delivery. Claiming before the token wait meant a stop during that wait
([ADR 0079](0079-a-google-client-carries-what-cancels-it.md)) needed a second write to
restore the schedule. If the disk filled up, a message that never left looked sent.

## Options considered

A separate pre-dispatch state would have to preserve the previous hold and support older
files. Recording dispatch after the request risks repeating a send after a crash.

## Decision

For the clock and Send now, leave the original entry on disk through token acquisition.
Only then conditionally claim it. A cancellation or reschedule during the wait can win.
Check the stop signal, account and clock rules just before publishing the claim. Wait
for that write before starting the network timeout. Never send without a saved claim.

## Consequences

The format is unchanged. Startup holds an overdue schedule as missed and preserves a
prior hold. A crash between publishing the claim and starting the request can still
leave an unconfirmed message. Treat it and old sending records conservatively: neither
is safe to retry automatically.

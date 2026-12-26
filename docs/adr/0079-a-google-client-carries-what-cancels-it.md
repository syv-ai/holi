# 0079: A Google client carries what cancels it

- Status: Proposed
- Date: 2026-12-24

## Context

Turning Google off, removing a vault or quitting waits for the work Google has running, so
that no late result lands afterwards. The mail attention poll, the calendar reminders and
the automation triggers waited without cancelling their requests: about 15 seconds when
Google's token endpoint did not answer and 20 when its APIs did not. By the code the two
can follow each other. The scheduled send already cancelled its token wait and its draft
read, by handing a signal through each Gmail function it calls.

The owner decided for scheduled sends that this wait is not acceptable, and that a send
already handed to the network is never cancelled.

## Options considered

- Hand a signal through every function that reads, as the scheduled send did. Each new
  read is a place to forget it, and the calendar and Gmail readers are shared with views
  that have nothing to cancel.
- Stop waiting for the polls. A late result could then land after the stop, and the next
  activation could start beside the old one.
- Cancel the token refresh itself. Accounts share a refresh between vaults, so stopping one
  vault would fail another that is still running.
- Give the client that makes the requests the signal of the work it is made for.

## Decision

`GoogleApi` takes an optional `untilDispatched` signal. When it aborts, the client stops
waiting for a token, cancels its reads and refuses to dispatch a write. A write it has
already dispatched is left alone. The rule is in the client, so no reader handles it.

Each loop makes its client with the signal of its own life: the vault's activation for
triggers, mail classification and scheduled sends, the shared mail poll's retirement when
its last vault leaves, and the reminders' close. Only the wait for a shared token refresh
is cancelled, never the refresh.

Send now follows the same rule as the clock. A stop cancels it before it leaves and puts the
message back to scheduled or held, or waits for the answer once it has left. A stop can be a quit
that closes the window before the answer is seen, so a message still held afterwards is stored
as not yet announced, and the next start tells the person.

## Consequences

- A stop waits on Google only for a scheduled message that has left, up to the request's
  20 second limit.
- After Google is turned off rather than Holi quit, that next start can repeat what the person
  already saw. The signal does not say which stop it was, and a repeat is better than silence.
- Putting a message back is a write to the schedule file. If it fails, a message already marked
  as sending stays so, and the next start holds it as one whose outcome is unknown although it never left.
- A new loop that a stop waits for has to make its client with a signal. One that does not
  is waited for in full.
- A loop has to treat a cancelled read as no answer. The loops already drop what arrives
  after their stop, and they do not log a cancelled poll as a failure.
- Work asked for in a view is still neither cancelled nor waited for, apart from Send now and
  file uploads. Uploads keep their own cancellation, which a stop triggers.

# 0046: Machine-local scheduled send

- Status: Proposed
- Date: 2026-12-21

## Context

A person wants a reviewed Gmail draft to go out later, from the Mail view or by asking the
agent. Gmail's API sends a draft at once (`users.drafts.send`) and does not expose the product's
Schedule send. Holi has no server, and main is the sole token authority
([Google](../features/google.md)), so nothing but this machine can send on the person's behalf.

The owner settled the delivery policy on the issue: scheduling is machine-local, Holi keeps the
draft and sends it at the chosen time while it is running and online, and a missed time is held
and asks again, never sent late. Sending is irreversible, so everything else follows from not
sending anything the person did not approve, and not sending anything twice.
[ADR 0014](0014-mail-state-and-send-consent.md) holds the consent rule this extends.

## Options considered

- Where the schedule lives: in the vault, in the Gmail draft (a header or label), or in the app
  data folder. A vault file syncs to every clone, so two machines would both send. A marker on the
  draft travels with the account to other machines and clients for the same reason, and rewrites
  the message that was approved.
- What fires it: the automations scheduler, the background reminder loop that covers every
  registered vault, or a clock on the activated vault. The automations scheduler runs prompts from
  schedule files in the vault and keeps its state there; reusing it would put the schedule in the
  vault. The reminder loop shows that work for a vault that is not on screen can be bound safely,
  but it only raises notifications.
- What is sent: the draft as it is at that time, or a copy of the bytes taken at approval and sent
  with `messages.send`. A copy sends exactly what was approved but leaves the draft behind as an
  unsent orphan and makes Holi a second home for mail.
- How the agent's approval shows the audience and the time: a second prompt in main, the gate
  reading the draft from Google, or the command line carrying them with main checking them.
  Main has no prompt of its own ([ADR 0014](0014-mail-state-and-send-consent.md)), and the gate
  is a hook that sees only the command line and holds no token.
- A time that passes: send as soon as Holi is back, send within a tolerance, or hold.

## Decision

**Delivery.** `google-scheduled-sends.json` in the app data folder holds the schedule, keyed by
vault remote and then by the vault's Google connection, never in a vault and never on the draft.
One coordinator in the process-wide Google owner reads and writes it. A clock on the activated
vault (every 20 seconds, and once at activation) sends what is due through that vault's own
connection. Nothing fires for a vault that is not the activated one: its times pass and are held
when it is next opened. The schedule belongs to one machine; another machine with the same vault
and account knows nothing of it.

**The missed-time rule.** A send is due from its time until five minutes after it, the tolerance
calendar reminders already use, which covers the clock's interval and a wake from sleep. Past
that it is held as missed and nothing is sent. While Gmail cannot be read (offline, rate limited)
the entry stays scheduled and is tried again on the next tick, so an outage shorter than the
tolerance still sends and a longer one is held. A held entry is never sent by the clock again,
only by the person: send now, reschedule, or cancel.

**The approval binding.** Scheduling reads the draft and stores a fingerprint of what will be
sent: recipients, subject, both bodies, thread, and each attachment's name, type and bytes, with
the recipients, the subject, the instant and the machine's time zone beside it for display. At the
time, the draft is read again and sent only if the fingerprint is the same. A changed draft is
held as changed and a missing one as gone (sent or deleted in Gmail). Send now and reschedule make
the same check, so a held entry can never send text nobody approved; a changed draft is approved
again by scheduling it from the composer. The draft itself is sent with `drafts.send`, which
removes it, so there is one message and no orphan. Between the check and the send there is a
window of one request in which an edit elsewhere would go out; closing it means sending a copy,
which was rejected above.

An account change holds everything scheduled on that connection, durably: disconnecting,
removing, an expired grant, and a reconnect or relink all raise the accounts manager's change
event, and the coordinator holds on any of them. At the time, the vault must still be bound to the
same connection id, and the binding must still be current when the send is dispatched.

**The agent.** `holi google send --draft <id> --at <local time> --zone <IANA zone>` with the
draft's recipients repeated as `--to`, `--cc` and `--bcc` schedules instead of sending. It stays
under the `send` verb because every vault's gate already asks for `send`, including vaults whose
shipped hook predates this; a new verb would not be gated there. The gate's prompt states the
date, time, zone and recipients it read from the command, and main refuses the command unless
those recipients are the draft's and the zone is this machine's, so what the person approves is
what is stored. Approval is given once, when scheduling; the fingerprint is what keeps it valid
until the time. `holi google scheduled` and `cancel-scheduled` do not ask: neither reaches anyone.
Send now and reschedule are UI actions only, as an agent's reschedule is a cancel and a new, gated
schedule.

**Exactly once.** Before the request is dispatched the entry is written as sending. Success
removes it. A write Google did not confirm (`GoogleWriteUncertainError`, the existing class for a
dispatched write with no answer or a 5xx) holds it as unconfirmed, and so does finding an entry
still marked sending that this process did not dispatch, which is what a crash leaves. An
unconfirmed entry is never retried by Holi. The person may send it: that reads the draft first,
and because Gmail removes a sent draft, a send that did go through is found as gone rather than
sent twice.

## Consequences

Scheduled mail needs this computer awake and online with Holi running on that vault at the time.
Working in another vault at the time means the send is held, which is safe and visible but may
surprise; moving the clock to the background loop would lift that at the cost of sending for a
vault that is not on screen. Editing a scheduled draft, in Holi or in Gmail, holds it rather than
sending the new text. A vault with an older shipped gate is still asked, with the generic prompt
for sending a draft and the full command above it, until `holi skills update`. The fingerprint
download includes attachment bytes at scheduling and at the time.

Open points for the owner: the five-minute tolerance; holding on every account change, which also
holds when an account is only re-selected as the vault's default; and whether the clock should
cover vaults that are not activated.

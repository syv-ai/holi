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
- An agent's cancel: delete silently, gate it like a send, or hand the entry to the person. A
  gate reaches only vaults with the new hook.

## Decision

**Delivery.** `google-scheduled-sends.json` in the app data folder holds the schedule: one list
per vault remote, each entry naming the Google connection it was scheduled on. It is never in a
vault and never on the draft. One coordinator in the process-wide Google owner reads and writes
it. A clock on the activated vault (every 20 seconds, and once at activation) sends what is due
through that vault's own connection, one check at a time: a check that is still running when the
next one is due is joined, never run beside. Nothing fires for a vault that is not the activated
one: its times pass and are held when it is next opened. A hold is announced once. The announcement is a pull: the Google renderer
asks main what is held and not yet announced (`google.announceHeldScheduled`) when its vault
starts and whenever main signals a new hold, and only that answer marks an entry as announced,
so a hold made before the renderer was listening, or while another vault was open (an account
change holds across vaults), is still shown as a toast. Main also raises a desktop notification
for a new hold on the activated vault, which the system shows only when no Holi window has the
focus. The schedule belongs to one machine;
another machine with the same vault and account knows nothing of it. Closing the last window
quits Holi ([ADR 0038](0038-quit-on-last-window.md)) and nothing asks first, so mail scheduled
for a time when Holi is not running is held as missed at the next start.

**The missed-time rule.** A send is due from its time until five minutes after it, the tolerance
calendar reminders already use, which covers the clock's interval and a wake from sleep. Past
that it is held as missed and nothing is sent. The time and the account binding are checked
last, after the entry is claimed and the token is fresh, as the request is handed to the network
(`main/scheduled-mailbox.ts`), so the latest a message can leave is the tolerance plus that one
request, which times out after 20 seconds. The same place records whether the request was
written. Anything that keeps it from being written keeps the entry scheduled, and the next check
tries again: Gmail cannot be read, the token cannot be refreshed, the claim cannot be written. An outage
shorter than the tolerance therefore still sends and a longer one is held. A held entry is never
sent by the clock again, only by the person: send now, reschedule, or remove.

A local date and time become an instant in one function both doors use
(`shared/scheduled-send.ts`). A time the clocks skip on a daylight saving night does not exist
and is refused. A time they repeat happens twice, and Holi refuses it too rather than pick one
for the person: the hour lost is one a year, and no approval then has to explain an offset.

**The approval binding.** Scheduling reads the draft and stores a fingerprint of what will be
sent: the From and Reply-To headers, recipients, subject, both bodies, thread, and each
attachment's name, type, disposition, content id and bytes, with the recipients, the subject, the
instant and the machine's time zone beside it for display. Headers Gmail derives from the thread
(In-Reply-To, References) are covered by the thread id. At the time, the draft is read again and
sent only if the fingerprint is the same. A changed draft is held as changed and a missing one as
gone (sent or deleted in Gmail). Send now and reschedule make the same check, so a held entry can
never send text nobody approved; a changed draft is approved again by scheduling it from the
composer. The draft itself is sent with `drafts.send`, which removes it, so there is one message
and no orphan. Between the check and the send there is a window of one request in which an edit
elsewhere would go out; closing it means sending a copy, which was rejected above.

Every step that changes an entry is conditional on the entry still being the one that was read:
same state, time and fingerprint. A reschedule or a cancel that lands while the clock is checking
the draft therefore wins, and the clock sends nothing.

A draft that is sent or discarded by hand, through any door of `google.send` or
`google.discardDraft`, goes through the same claim as the clock. While the clock is sending it,
the send or discard by hand is refused; otherwise the entry is claimed first, so the clock stays
off it, and success takes the schedule with it. A send by hand whose outcome is unknown leaves
the entry held as unconfirmed, and any other failure, or a discard whose outcome is unknown,
puts the schedule back as it was. When the schedule file cannot be read at all, a send or
discard by hand goes ahead as if nothing were scheduled: refusing all mail would be worse than a
stale entry, which is held as gone at its time.

An account change holds everything scheduled on that connection, durably: disconnecting,
removing, an expired grant, and a reconnect or relink all raise the accounts manager's change
event, and the coordinator holds on any of them. At the time, the vault must still be bound to the
same connection id, and the binding must still be current when the send is dispatched.

**The agent.** `holi google send --draft <id> --at <local time> --zone <IANA zone>` with the
draft's recipients repeated as `--to`, `--cc` and `--bcc` schedules instead of sending. It stays
under the `send` verb because every vault's gate already asks for `send`, including vaults whose
shipped hook predates this; a new verb would not be gated there. The gate has one rule
for both of its confident answers. It says that a command sends now (kind `send`), or that it
schedules, with the date, time, zone and recipients (kind `schedule`), only when the whole
command is exactly one plain `holi google send` made of literal words: bare words and quoted
text, a here-document body for a composed send, and at most a trailing comment or `2>&1`. The command
must start with the bare word `holi`, since a path or zsh's `=holi` runs whatever is there. A
here-document counts only when its delimiter is quoted or its body holds no `$`, backtick or
backslash, because the shell expands and joins lines in an unquoted one. The options are walked
once with the CLI's own table of which take a value, which repeat and which are flags
(duplicated in the hook, which ships as one file; a test keeps the two equal), and an empty
value, a value that starts with a dash, an unknown option or a stray word is not literal. It
does not try to read more shell than that. Everything else that reaches `send` is answered
without confidence, as `unreadable` when a schedule option is visible and `send-or-schedule`
otherwise, and the prompt says the command may send now or later and that what is shown may not
be everything: a second command, a function or alias definition, a pipe, `&`, any other
redirection, a variable or substitution, `$'…'`, a backslash, a brace or glob character, an
unterminated quote, a wrapper such as `bash -c`, `eval` or `xargs`. A schedule is `unreadable`
too when it carries an option the gate does not know, one given twice, a value that starts with
a dash or a date that does not exist. A draft sent now is a plain send only when the draft is
all the command names: with a recipient, a subject, a body or an attachment beside it the gate
answers `send-or-schedule` and does not say the recipients are in the draft. A plain send is
also unsure when it carries an option the prompt does not show (`--account`, `--vault`,
`--json`, `--fields`, `--body`), when it names neither a draft nor an address in `--to`, and when a quoted
value holds a control or formatting character (an escape sequence, a direction override, a tab
or a line break), so no confident prompt shows one. Beyond that the gate does not judge what a
value says: a subject or an attachment name worded like part of the prompt is shown as written,
which is a known limit. A confident prompt says where the text comes from: stdin for a composed
send, the draft for a draft. The gate skips a here-document's body only when it can read the
delimiter with certainty: plain characters, single-quoted parts, double-quoted parts without
`$`, a backtick or a backslash, and a backslash before a plain character, after a `<<` that
stands at the start of a word outside brackets and arithmetic. Otherwise, and when the end is
never found, it reads what follows as commands. The hook writes its answer and exits only when the write
has flushed, so a long command is answered in full. The hook reports
its answer on stderr as one JSON line: the kind and, for the two confident kinds, the draft id,
the recipients, the subject, the attachments, and a schedule's time, zone and `--replace`. Only
its tests read that line. The cost is that a body piped into `send`, common
until now, gets the unsure prompt; the shipped skill tells the agent to use a here-document. Main refuses the command unless the
recipients are the draft's and the zone is this machine's. Approval is given once, when
scheduling; the fingerprint is what keeps it valid until the time. A draft that already has a
time is refused unless the command carries `--replace`, which the gate's prompt states. Main
treats `--at` as present whenever it is written: an empty or malformed time is refused, never read as a plain send, and so are `--zone` or `--replace` without `--at`, and `--at` with
`--attach`, a subject or a body. `send` and `reply` refuse options they do not have, so `reply
--at` is refused instead of sent. Main refuses a draft sent now together with `--to`, `--cc`, `--bcc`, `--subject`, `--body` or
`--attach`, an empty value included: the draft is sent as it is, and a `--cc` that used to be
dropped without a word is now a refusal. Text on stdin beside `--draft` is not refused: the CLI
reads stdin only for a command that takes it, so main never sees it, and it is not sent. The
gate is unsure about a here-document beside a draft. Main also refuses an empty `--draft`, which used to be read as
no draft and sent a new message, and a recipient or attachment value that is itself an option
(`--cc --draft`), which the CLI's repeating options would swallow.

Provisionally, an agent's cancel never deletes. `holi google cancel-scheduled` turns the entry
into a held one, cancelled by the agent, and raises the same notification as any other hold; the
person then sends it, reschedules it or removes it. This needs no gate, so it holds whatever hook
version a vault has, and it applies to entries the person scheduled in Mail as well. `holi google
scheduled` lists and does not ask. Send now and reschedule are UI actions only.

**Exactly once.** One claim serves the clock and Send now: the entry is written as sending,
conditional on its state, time and fingerprint, before the request is dispatched, and the process
remembers that it holds that claim. Only the claimer clears that memory. Success removes the
entry. A send Google answered with a refusal is held as refused with Google's words. Any other
failure after dispatch (`GoogleWriteUncertainError`, the existing class for a dispatched write
with no answer or a 5xx, or anything the coordinator cannot classify) is held as unconfirmed.
So is an entry found as sending that no running check of this process claimed, which is what a
crash during the request leaves.

An unconfirmed entry may already have been sent. The clock never sends it and it cannot be
given a new time, by reschedule or by scheduling the draft again from the composer or the agent:
the person can remove it, or send it after being told it may have gone, with Send now
under Scheduled or Send in the composer, which ask first. Both refuse for a minute after the
claim, three times the request timeout, so the first request has ended one way or the other,
and then read the draft first. The agent's `send --draft` on such an entry is refused with
those words, as it has nobody to ask. Gmail removes a sent draft, so a
send that did go through is found as gone and is not sent twice.

**A lost schedule.** A schedule file that cannot be read is set aside under a timestamped name
(`google-scheduled-sends.json.unreadable-<time>`, each kept) and the schedule starts empty.
Nothing is sent from it. Holi says once that the schedule was lost and that the drafts are still
in Gmail Drafts, as a toast if the renderer is listening at that moment and as a desktop
notification if no Holi window has the focus; a person who is looking at neither is not told
again. A file written by a newer Holi is left exactly as it is, and so is a damaged one that
cannot be set aside (a folder that cannot be written): listing, scheduling, rescheduling and
cancelling are refused with the reason, which the Scheduled view shows, the clock sends nothing
and logs the reason once.

## Consequences

Scheduled mail needs this computer awake and online with Holi running on that vault at the time.
Working in another vault at the time means the send is held, which is safe and visible but may
surprise; moving the clock to the background loop would lift that at the cost of sending for a
vault that is not on screen. Quitting with mail scheduled says nothing. Editing a scheduled
draft, in Holi or in Gmail, holds it rather than sending the new text; the composer says so. A
vault with an older shipped gate is still asked, with the generic prompt for sending a draft and
the full command above it, until `holi skills update`. The fingerprint download includes
attachment bytes at scheduling and at the time. A draft sent through `holi google api`, or sent or deleted in Gmail itself, is not seen until
its time, when it is held as gone.

Open points for the owner: the five-minute tolerance; holding on every account change, which also
holds when an account is only re-selected as the vault's default; whether the clock should cover
vaults that are not activated; refusing a repeated daylight saving hour instead of choosing one;
the agent's cancel becoming a hold; whether quitting with mail scheduled should ask; one announcement names one account, the first
held entry's, though holds may span several; and connecting the same Google account to another
vault raises a change for that connection, which holds this vault's scheduled mail too.

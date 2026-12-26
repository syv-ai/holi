# Agent inbox

## How it works

**`holi agent notify <title> <line> [--path p] [--session id]`** is how the agent asks for
attention. It adds an entry to the inbox, raises a native notification (the one reminders use) when
no Holi window has focus, and appends a line to the day's work log. `--path` is a vault path the
entry opens, held to what `holi docs open` may show (never `.holi/state/` or a secret file, the
shared `shownPathOrNull`), `--session` a session by job id (eight hex characters, or `p`, `j` or `r` and twelve; anything else is refused, so
no value can reach `claude attach` as a flag). Run from a background session, the `holi` script
fills `--session` itself, from `HOLI_JOB` for a run Holi started on Pi and otherwise from
`$CLAUDE_JOB_DIR`, so the agent never
passes its own id, and refuses a different one there (a `job` param is always the calling
session's, the rule [meetings](meetings.md) relies on); a `--path` is still what the entry opens first. A Pi notice keeps its job id.
Opening it returns to the originating vault and explains that the job has no terminal
([ADR 0069](../adr/0069-holi-names-the-job-of-a-run-it-starts-on-pi.md)). It answers `notified`,
`added to the inbox`, or `already in the inbox, not repeated`. It needs that vault’s runtime
to be open, not displayed. The ordinary CLI uses a private machine or vault endpoint
descriptor, not `.holi/state/bridge.local.env`; that file is for hook discovery. Switching
views keeps the runtime and its notification and logging routes available to background
sessions in that vault. A stopped runtime cannot accept notices. The seed allows it without a prompt ([agent-config](agent-config.md)):
asking would stop an unattended run at a prompt nobody sees.

**`holi agent log <line>`** appends one line to the day's work log and does nothing else: what is
worth remembering but not an interruption, such as a quiet run's "checked mail, nothing new". Like `notify` it needs that vault’s runtime open, and
the seed allows it too.

**Needs-you notifies.** When a session's listing goes into Claude Code's `waiting` status, the
inbox gets "_name_ needs you" with what it waits for, opening that session. It is an edge per
session: once on the way in, and again only after the session has stopped waiting. A session the
inbox already holds an entry for, of any age, counts as already told when Holi starts watching, so
restarting Holi or reopening the vault does not tell about a session still waiting. Not while the
person is plainly looking, which is a session Holi has a terminal open on with Holi's window
focused.

**Mentions.** A teammate's comment that mentions the person, arriving with a pull, becomes
"_login_ mentioned you" with the passage and the comment, opening the note
([note-comments](note-comments.md)). A task whose description newly names them becomes
"_name_ mentioned you in _title_" with that line, opening the task ([tasks](tasks.md)).

**Sessions missing from History.** When a session Holi ran could not be saved to History before the
vault was left, the inbox gets an entry with its name and the reason, unless the history file still
lists that session from before ([agent-sessions](agent-sessions.md)). The entry is there the next
time the vault opens, also while the history still cannot be read. With Inbox off, or an inbox that
cannot be written, only the log has it.

**Quiet rules.** A notice equal to an entry the inbox got in the last five minutes (same title,
line, path and session) is a repeat and raises nothing. Banners are at least 30 seconds apart: a
burst lands in the inbox with only its first on screen. A banner never shows over a focused Holi;
the entry is enough there.

**Disabled Inbox.** A notification requested while Inbox is off is refused without
adding an entry, logging the notice or raising a banner. This ordinary settings
refusal does not poison teardown: stopping and reopening the vault still work.
Turning Inbox off before a pending publication commits cancels that publication;
turning it back on does not replay the cancelled notice.

**When the inbox cannot be read or written.** `holi agent notify`, a dismiss and
marking as seen fail with the reason, and a needs-you or mention notice goes to the log. None of
it stops Holi from quitting or the vault from being left and reopened: teardown waits for
the writes it admitted, not for them to succeed. A write that does not end still holds it
up. Work-log appends of a notice remain best-effort.

**The inbox.** `.holi/state/inbox.local.json`, machine-local, newest first, at most 50 entries:
each has a time, a title, a line, and optionally a path or a session. Main pushes it to the
renderer as the agent's `inbox` event on every change (`state/inbox.ts`), which opens an entry's
note or session: a note as any arrival main asks for does, beside the agent when it has the focus,
and only when it passes the same `shownPathOrNull` check. A banner's click brings Holi forward and
opens the entry the same way. The Inbox at the top of the sidebar's Agents mode
([agent-sessions](agent-sessions.md)) lists them under **From your agents**, below the sessions
waiting on the person (`agents/inbox-entries.tsx`): newest first, each opening its note or session,
with an X that dismisses it. Being shown reads them all; the ones that were unread keep their mark
while the Inbox stays open. The Inbox's count adds the unread entries to the waiting sessions,
leaving out a waiting session's own "needs you" so it counts once.

## Rules

- The listing's `waiting` is the needs-you source, never a hook or the terminal.
- One native notifier: plugins reach it as `ctx.notify`, which raises nothing while a Holi window
  has focus.
- The inbox and the log are `.local.`: what ran on this machine is not the vault's content.

## Rejected

- A banner for every notice: a burst of them is noise, and the inbox already holds each one.
- A `Notification` hook for needs-you: late or partial ([agent-sessions](agent-sessions.md)).
- An inbox in the vault's synced content: one person's machine's runs, shown to every teammate.

## Code

- `apps/desktop/src/main/notifications.ts`: the native notifier; `main/index.ts` wires `notify`
  and `focused` into the plugin context
- `apps/desktop/src/plugins/agent/main/inbox/rules.ts`: repeats, banner spacing, the cap, the
  needs-you edge
- `apps/desktop/src/plugins/agent/main/inbox/inbox.ts`, `needs-you.ts`, `work-log.ts`,
  `unsaved-history.ts`, `capabilities.ts`: the inbox, the needs-you watch, the work log, the
  sessions missing from History, `agent.notify` and the inbox's
  verbs
- `apps/desktop/src/plugins/agent/renderer/state/inbox.ts`: the renderer's copy and opening an entry
- `apps/desktop/src/plugins/agent/main/claude/vault/shipped/.claude/skills/notify/SKILL.md`: the
  heuristic

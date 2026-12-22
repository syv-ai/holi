# 0050: An automation's run is judged only on a known session list

- Status: Proposed
- Date: 2026-12-22

## Context

An automation holds at most one live session: a run never starts on top of a previous
run that is working or waiting on the person. The scheduler decides that from two
things: the schedule's latest started run in `schedules.json`, and the agent's list of
live sessions.

Both could say "no run" when they did not know. The run history kept its newest 20
records of any kind, so 20 skipped moments pushed the started record out while its
session still waited on a permission prompt, and the next moment started a second run.
The session list began as an empty list and a failed `agent.sessions` call was ignored,
so a tick before the first listing read a working run as gone, marked it finished and
started another.

The three agents differ in what an absent session means. A Pi run and a Codex job are
child processes of Holi, held in memory: their lists are always complete. A Claude Code
background session outlives Holi, and Holi learns of it from `claude agents --json`.
When that read fails or times out, `agent.sessions` answers without the Claude
background sessions and cannot say so: its answer is an array by contract, and vault
apps written by other people call it (`holi.agent.sessions()`), as do the mail label
agent, the merge agent, the transcriber and `holi agent sessions`.

`schedules.json` is on the machines of people who use Holi today.

## Options considered

- Where the latest started run lives: a new field per schedule beside `runs`, or the
  history itself with a trimming rule that never drops it. A field is a second copy of
  the job id, start time and finish time that every writer has to keep equal to the
  record, and a file written before the field existed has none.
- Skipped moments while one run is held up: a record per moment, or one record that
  moves to the newest moment.
- What is unknown: the whole list until Claude's sessions are listed, or only the
  absence of a Claude run. The first stops Pi and Codex automations on a machine where
  Claude's listing never succeeds.
- How the scheduler knows whose run it judges: from the job id, or from the record. Pi
  and Claude ids look alike.
- A record with no agent on it, from before this change: read as a Claude run, or by
  the rule of the machine's default agent today. The default may have changed since the
  run started, and reading a live Claude session by Pi's rule calls it gone.
- How the agent says what its list is complete for: `agent.sessions` rejecting or
  changing shape, or a second capability beside it.
- Where the scheduler gets the list: a copy it keeps from the agent's events and
  answers, or the agent, asked when a run is judged. A copy can disagree with the agent.
- A run whose standing is unknown: treated as gone, recorded as a skipped moment, or
  waited out. A skipped record moves the schedule's last-run time, so the moment would
  be lost instead of running once the answer is known.
- How a held run is released when the listing never works: only by the listing, or
  also by the session's own turn end.
- Claude Code not found: unknown for ever, or a Claude list that is known to be empty.

## Decision

**History.** The history is trimmed by one function, used wherever a record is added:
the newest 20 records, plus the latest started record when it is older than those. The
file format is unchanged apart from the field below.

A moment skipped because the previous run is working or waiting replaces the record at
the head of the history when that record is the same skip (same trigger, same message).
Its time is the newest skipped moment.

**The rule.** A started record carries the `provider` that ran it. The run a decision
depends on is the schedule's latest started record, and one function judges it:

- no such record, or one Holi finished and did not leave open: gone, without asking the
  agent. A run left open because someone had a window on it (`kept`) is still judged;
- a session with its id in the agent's answer is live, whoever listed it;
- with no answer from the agent, the run is unknown;
- a Pi or Codex run that is not in the answer is gone;
- a Claude run that is not in the answer is gone only once Claude's background sessions
  have been listed for the open vault. A record without a `provider` is read as a
  Claude run, whatever the machine's default agent is now.

**The agent says what its list is complete for.** `agent.inventory` (the `ui` door
only) answers the agent's rows with `backgroundListed`: whether a read of Claude's
background sessions has been applied for the open vault. Asked while it is false, it
tries the read first. `agent.sessions` is unchanged.

**Automations ask when they judge.** The scheduler keeps no copy of the list. A tick
asks `agent.inventory` at most once, the first time a run in it needs judging, and uses
that answer for every schedule in the tick; it asks again only after its missed-Stop
check acted on a run. Run now asks for itself, and so does each look of the close poll
after a turn end. An ask ends when the agent answers or the scheduler detaches. The
agent's `sessions` event carries nothing the scheduler keeps: it is only how a session
reported as failed or aborted is recorded as failed, which the event itself names.

While a run is unknown:

- nothing starts on that schedule, in a tick or by Run now, and nothing is launched,
  stopped or recorded for it. Run now is answered with `UNAVAILABLE`. A due cron moment
  stays due. An event batch is not taken and stays waiting, file events included: they
  are batched like the others, not set aside as the run's own;
- a cron moment that waited this way is remembered by its due time and is not judged
  against its catch-up window when the answer comes: Holi was open for it. Only that moment is exempt, and Run now never sets it;
- the missed-Stop check leaves the run's record as it is;
- a turn end with nothing pending closes it all the same, as an idle run is closed: left
  to the person when they have a window on it, stopped otherwise. The event names the
  session, so nothing is inferred from an absence.

## Consequences

A history can hold 21 records. A file from an earlier version needs no migration: a
schedule whose started record is still in its history is read as before, and that
record is kept from then on.

Known limit: a file from an earlier version whose started record was already trimmed
away, while that session is still working or waiting, has lost the job id. The next
moment starts a second run beside it, once, and the first session stays open until the
person closes it. Matching live sessions to a schedule by name was rejected: a name is
not an identity.

Run history shows one skipped record for a run that is held up for as long as the skip
repeats with the same trigger and message, so it no longer says how many moments were
skipped.

A file a run writes while its standing is unknown is batched as an event, so that run
can be followed by one it caused itself.

A tick asks the agent only while some run is open, and an ask runs `claude agents` only
while Claude's sessions are not listed.

### Open points for the owner

- **Claude Code not found.** `backgroundListed` is true when Claude Code's command does
  not resolve at the moment of asking: the `HOLI_CLAUDE_BIN` override, the login PATH
  captured at startup, the process PATH and the fallback folders. It is a lookup, not a
  fact about the machine. Where it is wrong (the file is being replaced by an update,
  say), a working Claude run is read as gone and its record finished, and a second run
  can start once the command resolves again; while it does not resolve Holi cannot
  launch Claude either. The alternative leaves a record from before this change holding
  its schedule for ever on a machine without Claude Code.
- **A list that was read once and is stale** (issue #1446, also true before this
  change). `backgroundListed` says a read has been applied, not that one has been
  applied since the run started. When the first read succeeds and later ones fail, a
  Claude run started after the last good read is missing from the answer and is read as
  gone: it is marked finished and the next moment starts another. Closing this needs the
  agent to say which read its answer comes from.
- **A held automation.** A Claude run that is open, is not listed because every read
  fails, and never reports a turn end holds its schedule: no later moment runs and Run
  now is refused, with one log line when a moment starts waiting. A record without a
  `provider` on a machine whose default agent is Pi or Codex is held the same way.
  Nothing in the interface shows a held automation.

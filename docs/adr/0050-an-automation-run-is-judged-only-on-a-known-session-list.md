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
- How the agent says what its list is complete for: `agent.sessions` rejecting or
  changing shape, or a second capability beside it.
- A run whose standing is unknown: treated as gone, recorded as a skipped moment, or
  waited out. A skipped record moves the schedule's last-run time, so the moment would
  be lost instead of running once the answer is known.
- Claude Code not installed: unknown for ever, or a Claude list that is known to be
  empty.
- Whether a start waits for the read it asks for, and for how long.

## Decision

**History.** The history is trimmed by one function, used wherever a record is added:
the newest 20 records, plus the latest started record when it is older than those. The
file format is unchanged apart from the field below.

A moment skipped because the previous run is working or waiting replaces the record at
the head of the history when that record is the same skip (same trigger, same message).
Its time is the newest skipped moment.

**The rule.** A started record carries the `provider` that ran it. For the run a
decision depends on:

- a session with its id in the agent's list is live, whoever listed it;
- a Pi or Codex run that is not in the list is gone;
- a Claude run that is not in the list is gone only once Claude's background sessions
  have been listed for the open vault. A record without a `provider`, written before
  this change, is read as a Claude run: a Pi or Codex run does not survive the restart
  that installs the change;
- before automations have received any list from the agent, every run is unknown;
- a schedule whose latest started record is finished, or that has none, has nothing to
  judge and starts.

**The agent says what its list is complete for.** `agent.inventory` (the `ui` door
only) answers the same list as `agent.sessions` with `backgroundListed`: whether a read
of Claude's background sessions has been applied for the open vault. Asked while it is
false, it tries the read first. `agent.sessions` is unchanged.

Provisional, for the owner to confirm: when Claude Code is not installed (its command is
not found), `backgroundListed` is true. Holi can neither list nor stop a session there,
and otherwise a record from before the change would hold its schedule for ever. A read
that fails for any other reason leaves it false.

**Automations.** Automations keep the last list the agent published or answered
(`main/live-sessions.ts`): every `sessions` event replaces it, an `agent.inventory`
answer fills it only when no list has arrived yet, and `backgroundListed`, once true,
stays true for the activation.

While a run is unknown:

- starting a run on that schedule asks the agent again and waits up to five seconds for
  the answer. Still unknown, it refuses, in the one function every start goes through:
  nothing is launched or stopped and no run record is written. A due cron moment stays
  due and Run now is answered with `UNAVAILABLE`. An event batch is not taken and stays
  waiting;
- a cron moment that waited this way is not judged against its catch-up window when the
  answer comes: Holi was open for it;
- closing the run concludes nothing: a turn end and the missed-Stop check leave its
  record as it is, and the missed-Stop check asks the agent again.

A session the agent reports as failed or aborted is recorded as failed whatever is
known: the event itself names that session.

## Consequences

A history can hold 21 records. A file from an earlier version needs no migration: a
schedule whose started record is still in its history is read as before, and that
record is kept from then on.

Known limit: a file from an earlier version whose started record was already trimmed
away, while that session is still working or waiting, has lost the job id. The next
moment starts a second run beside it, once, and the first session stays open until the
person closes it. Matching live sessions to a schedule by name was rejected: a name is
not an identity.

Known limit, also true before this change: `backgroundListed` says a read has been
applied, not that one has been applied since the run started. When the first read
succeeds and later ones fail, a Claude run started after the last good read is missing
from the list and is read as gone: it is marked finished and the next moment starts
another. Closing this needs the agent to say which read its answer comes from.

Run history shows one skipped record for a run that is held up for as long as the skip
repeats with the same trigger and message, so it no longer says how many moments were
skipped.

A Claude automation whose run is open while Claude's listing keeps failing does not run
again, and that run is not closed, until a read succeeds. Each tick then asks the agent
again, which runs `claude agents`. Nothing in the interface says so; the schedule
logs one line when it starts waiting. Pi and Codex automations, and schedules with no
open run, are not held.

A start that has to ask waits up to five seconds, in a tick or in Run now.

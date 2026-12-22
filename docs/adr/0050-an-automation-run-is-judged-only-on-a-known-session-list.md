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

`agent.sessions` itself cannot say that it does not know. Background sessions outlive
Holi, and the agent learns of them from `claude agents --json`. When that read fails or
times out, the agent keeps the rows it had, none after a restart, and `agent.sessions`
answers with an empty list. Its answer is an array by contract: vault apps written by
other people call it (`holi.agent.sessions()`), as do the mail label agent, the merge
agent, the transcriber and `holi agent sessions`.

`schedules.json` is on the machines of people who use Holi today.

## Options considered

- Where the latest started run lives: a new field per schedule beside `runs`, or the
  history itself with a trimming rule that never drops it. A field is a second copy of
  the job id, start time and finish time that every writer has to keep equal to the
  record, and a file written before the field existed has none.
- Skipped moments while one run is held up: a record per moment, or one record that
  moves to the newest moment.
- An unknown session list: treated as empty, recorded as a skipped run, or waited out.
  A skipped record moves the schedule's last-run time, so the moment would be lost
  instead of running once the list is known.
- Who says the list is known: automations, from having received an answer or an event,
  or the agent, the only party that knows whether a read has ever succeeded.
- How the agent says it: `agent.sessions` rejecting or answering `null` until a read has
  succeeded, or a second capability beside it. Changing `agent.sessions` breaks the
  array its other callers rely on, vault apps among them.
- An answer and an event that cross: keep the first, keep the last to arrive, or read
  again.
- Whether a tick waits for the read. A read that never settles would hold the tick, and
  with it every later tick and the scheduler's disposal.

## Decision

**History.** The history is trimmed by one function, used wherever a record is added:
the newest 20 records, plus the latest started record when it is older than those. No
field is added and the file format is unchanged.

A moment skipped because the previous run is working or waiting replaces the record at
the head of the history when that record is the same skip (same trigger, same message).
Its time is the newest skipped moment.

**The agent says when it knows.** `agent.listedSessions` answers `null` until a read of
the background sessions has succeeded for the open vault, and the same list as
`agent.sessions` after that. Asked while no read has succeeded, it tries one first.
`agent.sessions` is unchanged.

**Automations.** The list the scheduler is given is a list or `null`
(`main/live-sessions.ts`). It becomes a list only from an `agent.listedSessions` answer.
A failed call or a `null` answer leaves it `null`. A `sessions` event that arrives while
it is `null` is not taken as the list; it makes automations ask again. Once the list is
known, each event replaces it. An event that arrives while a read is in flight makes
that read ask again, up to three times, so an answer older than an event is not kept.

While the list is `null`:

- starting a run refuses, in the one function every start goes through: nothing is
  launched, stopped or recorded. A due cron moment stays due and an event batch stays
  waiting. Run now is answered with `UNAVAILABLE`;
- closing a run concludes nothing: a turn end and the missed-Stop check leave the run's
  record as it is;
- each tick, and each refused start, asks for the list again without waiting for the
  answer, and the tick logs a line.

A session the agent reports as failed or aborted is still recorded as failed while the
list is `null`: the event itself names that session, so nothing is inferred from an
absence.

## Consequences

A history can hold 21 records. A file from an earlier version needs no migration: a
schedule whose started record is still in its history is read as before, and that
record is kept from then on.

Known limit: a file from an earlier version whose started record was already trimmed
away, while that session is still working or waiting, has lost the job id. The next
moment starts a second run beside it, once, and the first session stays open until the
person closes it. Matching live sessions to a schedule by name was rejected: a name is
not an identity.

Run history shows one skipped record for a run that is held up, however many moments
passed, so it no longer says how many were skipped.

While Claude Code's listing does not succeed, no automation runs and no run is closed,
whichever agent the automation uses: a machine where `claude agents --json` always
fails, or has no Claude Code, runs no automations. Nothing in the interface says so.
A cron moment that waits longer than its catch-up window is recorded as missed, by the
existing rule.

After one successful read the list counts as known for as long as the vault stays open.
A later read that fails keeps the rows of the last one that succeeded.

The first tick after the list becomes known is the one that acts on it, so a moment due
while the list was unknown starts up to one tick late.

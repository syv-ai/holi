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
- What makes the list known: the first `sessions` event, or an answer to
  `agent.sessions`. The agent publishes an event whenever one of its sources changes,
  which can be before it has read its background sessions; the call waits for that read.
- Who asks again after a failed read: a timer in the plugin's activation, or the
  scheduler's own tick.

## Decision

The history is trimmed by one function, used wherever a record is added: the newest 20
records, plus the latest started record when it is older than those. No field is added
and the file format is unchanged.

A moment skipped because the previous run is working or waiting replaces the record at
the head of the history when that record is the same skip (same trigger, same message).
Its time is the newest skipped moment.

The session list the scheduler is given is a list or `null`. It is `null` until a call
to `agent.sessions` has answered with a list; `sessions` events replace the list only
after that. A failed call leaves it `null`. While it is `null`:

- starting a run refuses, in the one function every start goes through: nothing is
  launched, stopped or recorded. A due cron moment stays due and an event batch stays
  waiting. Run now is answered with `UNAVAILABLE`;
- closing a run concludes nothing: a turn end and the missed-Stop check leave the run's
  record as it is;
- each tick asks the agent for the list again before it closes or starts anything.

A session the agent reports as failed or aborted is still recorded as failed while the
list is `null`: the event itself names that session, so nothing is inferred from an
absence.

## Consequences

A history can hold 21 records. A file from an earlier version needs no migration: a
schedule whose started record is still in its history is read as before, and that
record is kept from then on. A started record that was already trimmed away is gone,
and with it the job id: such a session stays open until the person closes it.

Run history shows one skipped record for a run that is held up, however many moments
passed, so it no longer says how many were skipped.

If the agent never answers, no automation runs and no run is closed; a line is logged at
every tick and nothing in the interface says so. A cron moment that waits longer than
its catch-up window is then recorded as missed, by the existing rule.

An event that arrives between the agent computing its answer and the answer being
stored is not applied; the next event corrects the list.

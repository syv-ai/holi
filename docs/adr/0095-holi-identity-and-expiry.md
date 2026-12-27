# 0095: A Holi has one definition per vault, and revising a fact keeps its end date

- Status: Accepted
- Date: 2026-12-27

## Context

A folder, a YAML file and a local YAML file can name the same Holi. A run knows
only its id, so choosing a definition by path does not tell its commands which
memory they may change. In another vault the same id belongs to a different Holi.

A correction to a temporary fact could also make it permanent. The Memory tab
counted lines that would not reach a run.

## Options considered

- Prefer a folder or a local definition. That silently gives one definition the
  other's memory. Requiring paths instead would change the commands runs receive.
- Ask for an end date on each correction. Omitting it would still be ambiguous.

## Decision

List all definitions sharing an id as invalid, naming the other paths. A person
can resolve the conflict by path. Keep seen stamps separate by vault and id;
old stamps without a vault cannot safely be assigned to one.

A revision keeps the end date, even if it has passed. A run can set a new date
with `--until` or remove it with `--clear-until`. Show the resulting date when
there is one. Count only lines and bytes that load on the Memory tab. This
supersedes the corresponding parts of [ADR 0071](0071-a-holis-memory-keeps-its-budget-and-its-dates.md).

## Consequences

A previously seen report can appear once more. Existing definitions and memory
files are not renamed or migrated. An expired fact stays out of the prompt after
a correction unless its end date changes or is removed.

# 0111: A daily Holi memory review proposes one local diff

- Status: Accepted
- Date: 2026-12-29

## Context

Holi memory is shared vault content. An automated agent could make useful cleanup
suggestions after work, but unattended rewrites could remove context or conflict with
edits from another clone. A review also sends memory to a provider, so it must be
opt-in, bounded and transparent about its execution limits.

## Options considered

- Let the review agent edit memory directly. This is convenient, but turns a model
  suggestion into a shared write without a person's inspection.
- Store proposal state in the vault. This would sync a machine's pending proposal and
  consent to other machines, which cannot safely apply that proposal against their own
  local state.
- Use a local proposal and require an explicit apply. This keeps the write reviewable,
  but requires a synced ownership marker to prevent competing machines from generating
  conflicting proposals for the same Holi.

## Decision

Daily review is a per-Holi local opt-in. A synced owner marker designates one machine
per vault (`.holi/.dream-owner`); local consent and proposal state remain in machine
data. Disabling the review clears its proposal. Only the last opt-out releases the
marker.

Automations emits an idle signal after ten minutes of machine inactivity while the vault
is open. The Holis plugin considers eligible completed Claude Code and Pi runs with
reports, at most once per local day for each enabled Holi, including when a review
attempt fails. Codex is not eligible. The review agent receives only that Holi's
`MEMORY.md`, archive and bounded recent successful reports. It has no tools or write
scope. The separate vault-wide `.holi/memory/` is excluded.

A successful review can produce one local proposal. The person sees the exact before and
proposed memory plus the lines to archive. Applying rechecks that the source memory is
unchanged and archives moved facts before writing the proposal. Dropping removes only
the local proposal. Neither a model response nor a failed call changes shared memory.
Existing run and file-safety rules remain in force
([ADRs 0049](0049-holi-memory-reaches-a-run-as-notes.md),
[0065](0065-holi-follows-no-link-in-a-holi-folder.md),
[0071](0071-a-holis-memory-keeps-its-budget-and-its-dates.md),
[0086](0086-removing-an-automation-or-a-holi-stops-its-runs.md), and
[0102](0102-redaction-preserves-memory-lines.md)).

## Consequences

The proposal cannot silently alter synced memory. The marker coordinates synced clones,
but simultaneous offline claims can conflict. A person must inspect and apply the diff.
The review needs an open vault, the Automations plugin and an idle signal; it is not a
guaranteed offline or server-side job. Provider usage may incur cost. Claude Code and Pi
have different runtimes, and a no-tools request is not a universal sandbox; provider
limitations still apply.

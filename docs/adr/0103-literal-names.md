# 0103: A write rule across folders names one whole file

- Status: Accepted
- Date: 2026-12-27

## Context

[ADR 0051](0051-one-shared-check-for-allow-rules.md) allowed a Holi or schedule to match
task files in every folder. That also allowed `Edit(**/a*.md)`, which can match
`AGENTS.md` on a case-insensitive disk. Enough prefixes cover every note.

## Options considered

Checking only for patterns that match known instruction names would still let a list
cover ordinary notes. Rejecting folder grants would break the wizard and still leave the
vault's own permissions in effect.

## Decision

After `**/` require one literal filename, keeping the other name checks. Allow patterns
under a named folder. Keep the community plugin file-type policy of
[ADR 0073](0073-a-community-plugin-may-write-by-file-type.md).

A folder grant alone cannot exclude nested instructions. Claude Code file tools still
ask before writing them under ADR 0085. This does not turn Codex's writable folders into
file filters or add enforcement to Pi.

## Consequences

Existing rules such as `Edit(**/task.*.md)` make the definition invalid. Name the
folders instead, for example `Edit(Projects/task.*.md)`, and approve the change. Holi
cannot infer which folders to allow and does not rewrite the file.

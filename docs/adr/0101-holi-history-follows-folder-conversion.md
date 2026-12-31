# 0101: Holi history follows a one-file definition into its folder

- Status: Accepted
- Date: 2026-12-27

## Context

Jobs identify a Holi by vault and id, but its runs use the definition path. Moving the
vault-relative example solo.yaml to solo/holi.yaml hid earlier runs and left an in-flight
job unable to report. Some folders already have runs under both paths.

## Options considered

Looking up an old path only when reporting would still hide history and miss jobs at
removal. Using only the id would conflate conflicting definitions and local files.

## Decision

Supersede the folder-conversion limitation of
[ADR 0059](0059-a-holis-report-belongs-to-its-run.md). Within one vault, a unique folder
definition also reads the matching ordinary one-file history. Combine runs newest first
within the display limit, keeping one record per job. Check the credential and write the
report at the selected run's original path. Keep each path's bounded job list separate:
automation jobs have no run timestamp to order them across lists, and a late launch must
not consume a replacement file's state. Removal stops and retires jobs from both paths,
including jobs outside the visible history.

## Consequences

Existing runs can report without new approval under
[ADR 0100](0100-a-job-id-is-not-report-authority.md). Only the folder's own signed
approval can authorize new sends. A manual replacement at the same id is
indistinguishable from this conversion. Local YAML files, different ids and reverse
moves do not qualify.

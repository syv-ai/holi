# 0108: Preserve ignored files during pull and reconcile

- Status: Accepted
- Date: 2026-12-28

## Context

Git can replace an ignored draft when a teammate adds a file at the same path.
Abandoning a merge then removes the incoming file. Neither commit holds the draft.

## Options considered

- Let Git replace ignored files. Ignore rules say what to leave out of a commit,
  not what the owner is willing to lose.
- Refuse every collision. Files the operating system recreates, such as
  `.DS_Store`, can then stop sync repeatedly.

## Decision

Before moving files, ask Git which untracked files in the way it ignores. Pause
and name them, except for `.DS_Store` and `Thumbs.db`. Check the computed merge
as well as fast-forwards so opening a conflict cannot bypass the check.

This supersedes the ignored-file exceptions in
[ADR 0078](0078-an-unreadable-gitignore-stops-managed-commits.md) and
[ADR 0087](0087-a-merge-is-opened-and-abandoned-without-losing-edits.md).
The stricter rules for an unusable `.gitignore` still apply.

## Consequences

Moving the named file lets the next attempt proceed without losing either copy.
The check does not lock the folder against files created after it runs.

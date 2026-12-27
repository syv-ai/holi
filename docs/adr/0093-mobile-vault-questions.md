# 0093: Read-only questions across saved notes

- Status: Accepted
- Date: 2026-12-27

## Context

A question about the vault needs more evidence than the open draft. The note tools in
[ADR 0091](0091-mobile-note-tool-authority.md) must not widen their own scope.

## Options considered

- Give the model a vault search tool, mixing retrieved material with an editable session.
- Retrieve passages locally for a separate, tools-disabled request.

## Decision

Only an explicit Ask vault action from the full-note panel starts retrieval. End the
note conversation first. Rank public saved notes by question terms in paths and bodies,
then pass bounded excerpts and paths to a fresh on-device request. Display the retrieved
paths independently of the answer. Cancel when the originating draft or foreground
context changes. Never offer approval in this mode.

## Consequences

No index, new native permissions or cross-note edit authority are needed. Search reads
saved notes on demand, so large vaults take longer and unsaved drafts are not searched.
Keyword matching can miss synonyms. A source identifies supplied evidence, not a
verified claim by the model.

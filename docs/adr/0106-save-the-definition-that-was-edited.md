# 0106: Save the definition that was edited

- Status: Proposed
- Date: 2026-12-28

## Context

[ADR 0081](0081-a-definition-that-does-not-read-is-not-edited-by-field.md) protects
unreadable definitions. A valid edit by a person, an agent or a pull can also be lost
between opening an editor and saving. A local schedule has no Git history.

## Options considered

- Rely on watcher notifications. They can arrive after Save, or while the editor is
  keeping a draft.
- Compare approval fingerprints. These describe what can run, not the complete file.
- Compare the original text at save time. This also catches changes to comments and
  fields the editor does not display.

## Decision

A revision is the SHA-256 digest of the definition text, including whitespace. The
editor takes it from the list and keeps it with unsaved edits, even when untouched
fields follow a refresh. The UI capabilities require it for existing definitions. Main
compares it with the file it is about to edit under the file lock. A mismatch refuses
the write. A successful save supplies the revision for the next edit.

Only the schedule or Holi definition being written participates. Creating a schedule has
no previous version. Soul and memory files keep their own checks.

## Consequences

Even unrelated changes can require a person to copy their draft, reopen the editor and
reapply it. The editor does not guess how to merge permissions or prompts. The lock
serializes cooperating saves, not external processes. An outside writer can still race
the final check and rename.

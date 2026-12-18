# 0026: Exclusive mobile note creation

- Status: Accepted
- Date: 2026-12-14

## Context

A new mobile note needs a stable path before the application-owned draft coordinator
can edit it. Creating a file and opening its editor are separate outcomes: Settings
or a navigation failure must not conceal a successful write and invite another create.

## Options considered

- Create through the first draft save: conflates exclusive creation with revision-checked
  replacement and leaves the destination unresolved while typing.
- Treat navigation to the editor as creation success: loses acknowledgement when the
  native page changes after the file is written.
- Create a blank file exclusively, retain that result independently of navigation,
  then open it through the existing draft coordinator.

## Decision

Use the storage adapter's optional exclusive-create capability after validating a
Markdown basename and the current real, public folder. Production storage refuses
parent-folder creation. A dedicated scrollable native page retains the entered name
and useful failure until creation succeeds. Cancel before submission writes nothing;
Back and the interactive back gesture are blocked while creation is pending.

The creation page stays in the navigation stack beneath Settings or the vault chooser.
A successful result clears the naming form and refreshes the parent immediately or
on return, even while the creation page is covered. Returning offers an explicit open
action; navigation failure retries opening the same file, never creation. Only opening
the editor excludes the creation page from the back stack, so editor Back returns to
the originating folder. Replacing the vault may dispose the page, but cannot undo an
already committed file; that file remains in its original vault.

## Consequences

A crash between creation and editing can leave a valid empty note. It cannot replace
an existing file. Editing retains the application-owned draft, revision and recovery
contracts in [0024](0024-durable-mobile-note-drafts.md) and
[0025](0025-mobile-stale-draft-recovery.md). Creation acknowledges local storage, not
GitHub delivery. Moving, renaming and Git sync remain separate operations.

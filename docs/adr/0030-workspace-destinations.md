# 0030: Workspace destinations

- Status: Accepted
- Date: 2026-12-13

## Context

Navigating to Board, the Apps launcher or a sidebar app must not replace files,
reshape splits, detach sessions or make hidden documents appear displayed. Mail
owns account-scoped selections, drafts and send guards that must survive a visit
elsewhere without duplicating its state in the shell.

## Options considered

- Keep every destination as a regular tab. Navigation grows the strip and allows
  destination splits, conflating the working set with top-level navigation.
- Build a separate destination tree. This duplicates presentation and lifecycle
  ownership and risks independent Mail or terminal instances.
- Store a destination selection beside the regular workspace and present both
  through the existing view switch and retained hosts.

## Decision

Use one nullable destination key alongside the saved regular workspace. Board,
Apps and sidebar app descriptors are destinations; individual vault apps, files,
sessions, Settings, Graph and Catch up remain regular tabs. Visiting a destination
preserves entries, active selection, split shares and focus, order, sticky state
and history. Regular selection clears the destination. Split-only shortcuts and
content drops cannot operate on a hidden workspace. Destination close returns to
it; explicit regular-tab closes still save through the normal guards.

Persist destination selection with the per-vault machine-local workspace. Migrate
legacy destination entries out of tabs and splits, preserving surviving regular
members; resolve registered sidebar surface aliases to app destinations.

Render destinations through the same `TabView` and keyed portal hosts as regular
views. Mount only visited views. Retain Board and launchers by shell policy and
sidebar apps by `keepMounted` opt-in, independent of strip membership. Hidden
hosts are parked inert, lose focus and receive hidden/unfocused lifecycle props.
Contribution removal or vault departure disposes the domain view. A selected app
whose contribution is absent shows the existing not-running fallback.

## Consequences

The strip stays visible but unselected during destination visits. Selecting its
previous active entry or using destination close restores the saved workspace;
Ctrl-Tab starts with the most recent regular entry. Settings Back can restore the
destination. Actual display selectors, not regular workspace selectors, must drive
visibility, sidebar currentness and document read state. File/session inventory
continues to use regular workspace selectors. Retention remains in-memory only;
editor buffers and Mail drafts are not serialized into workspace storage. Existing
Mail account and send-consent guards remain owned by Mail, as in
[ADR 0014](0014-mail-state-and-send-consent.md), and sidebar state stays with the
view as in [ADR 0019](0019-sidebar-hosting-and-navigation.md).

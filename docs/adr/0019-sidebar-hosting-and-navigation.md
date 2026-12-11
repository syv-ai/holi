# 0019: Sidebar hosting and navigation

- Status: Accepted
- Date: 2026-12-11

## Context

The shell presents navigation and sidebars across core views and plugins, while
plugin views own their domain state. The navigation layout also has to work when
the sidebar is folded or presented inline on mobile, and some navigation actions
need the Files sidebar regardless of the current view.

## Options considered

- Let each view build and own a separate sidebar, duplicating shell layout and
  navigation behavior.
- Move plugin sidebar state into the shell, coupling shared presentation to
  plugin domains.
- Keep state with each view and lend shell-owned sidebar slots through portals,
  with responsive fallbacks and an explicit navigation override.

## Decision

The shell owns shared sidebar slots and layout; plugin views retain their state
and render into those slots through React portals. Where hosted slots are
unavailable, views use inline or folded fallbacks. The navigation rail is
machine-local navigation. A navigation-scoped Files override brings the Files
sidebar forward when an action requires it.

## Consequences

Shared shell layout remains consistent without transferring plugin state into
core. Each view is responsible for a usable fallback when slots are unavailable.
The rail arrangement is a machine preference, and navigation can temporarily
select Files without changing the view's own sidebar contribution. See the
[sidebar feature](../features/sidebar.md).

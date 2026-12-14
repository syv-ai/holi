# Nav menu

Navigation uses the sidebar's rail or footer and the [command palette](command-palette.md).
There is no separate `NavMenu` dropdown or `useNavItems` module in the renderer.

## Destinations and tabs

Board, the Apps launcher and sidebar apps such as Mail, Calendar and Meetings are
full-width destinations. The rail, footer, palette, shortcuts and plugin openers
select the same destination without creating a tab entry. The regular tab strip
stays visible, unselected, and files, sessions and splits remain open behind it.
Selecting a strip entry returns to that workspace; ⌃Tab chooses its most recent
entry and ⌘W returns without closing a hidden file. Destinations cannot split or
be dropped into tabs. See [tabs and split view](tabs-panes.md) and
[ADR 0022](../adr/0022-workspace-destinations.md).

Individual vault apps, files, sessions, Settings, Graph and Catch up remain tabs.
Current navigation and sidebar hosting follow the displayed destination, not the
hidden active regular tab. Availability and counts come from the same registered
contributions in either navigation layout; unavailable plugins leave no rail item.
Appearance can independently hide Board and Apps from both layouts without disabling
those destinations or their shortcuts and palette commands.

## Front page

Front page opens the configured target through the same shell opener. A destination
target selects that destination, even when requested beside; a file target remains
a regular tab. Opening a destination never clears the workspace. The configured
front-page landing still applies on the first visit to a vault in an app session.
See [Home](home.md) and [sidebar](sidebar.md).

## Code

- `apps/desktop/src/renderer/src/features/sidebar/sidebar-apps.tsx`: destination rows.
- `apps/desktop/src/renderer/src/features/sidebar/navigation-rail.tsx`: rail ordering.
- `apps/desktop/src/renderer/src/features/shell/app-shell.tsx`: presentation and openers.
- `apps/desktop/src/renderer/src/state/shell-tabs.ts`: per-vault workspace and navigation.

# Sidebar

The sidebar sits on the window's own ground, and the content floats beside it as one
rounded panel. Files and agent sessions share the sidebar rather than separate modes;
compact controls leave room for their lists. Other actions are one keystroke away in
the [command menu](command-palette.md) (⌘K).

## How it works

- **Vault switcher** (after shadcn's team switcher): the vault's initial on a tile, its
  name and owner, and a menu of vaults with Add vault.
- **The window's band** is the sidebar's top row: on macOS the traffic lights, then
  the sidebar toggle, with the rest a handle to drag the window by. Fullscreen hides
  the lights (`window:fullscreen`), moving the toggle to the band's start.
- **Files and Sessions** share a vertical, user-adjustable split, initially about
  **75% Files / 25% Sessions**, subject to their minimum sizes. Both lists scroll
  independently. The machine-local saved ratio wins on the first render and across
  reloads; resizing the window or sidebar does not replace the user's choice.
  `useGlobalPanelLayout('sidebar-files-sessions')` stores the layout under stable
  `files` and `sessions` panel ids. Without an agent sidebar, Files takes the space.
  - **Files** is the [file tree](file-tree.md). Its heading has **+** for a new note,
    a **Search** icon, then **⋯** for New folder, New task, what an app makes, the
    task-files and hidden-files filters, and Collapse all. Search opens the command
    menu, as ⌘K does; it is not a second field filtering the tree.
  - **Sessions** is the built-in agent's list ([agent sessions](agent-sessions.md)).
    **Inbox**, **History**, **Memory** and **+** sit in its heading as icons with
    tooltips and accessible names, not separate navigation rows. Optional controls
    follow their vault settings; the heading wraps on narrow sidebars. Inbox keeps
    its positive needs-you count. **+** starts a session in the default agent.
- **Plugins contribute without core knowing their domain.** `RendererPlugin.agentsMode`
  supplies the agent's navigation, sidebar and tab view. `agentsSlot` adds navigation,
  sections, Inbox entries and sessions; sections before order 100 sit above Files,
  and later ones follow Sessions. Unfinished [Automations](scheduled-agents.md) and
  [Holis](holis.md) have no visible entry points or locked placeholders. Their
  registrations, backend lifecycle, settings and existing session data remain.
- **Sessions open tabs** ([tabs and split view](tabs-panes.md)): a row picked, an Inbox
  card or a session started opens a session tab in the focused pane, selecting an
  existing tab rather than duplicating it. The selection follows the tab in front.
  A row's menu offers Open to the side. The plugin's `tabLook` gives the name, status
  dot and mark; views paint no ground of their own over the window's glass.
- **The bottom destination bar** is icon-only and wraps onto more rows when needed:
  **Mail, Calendar, Board, Apps, Meetings**, omitting unavailable features. Tooltips
  and accessible names retain each destination's label; positive unread or due counts
  remain visible, with no zero badges. Board's badge counts due tasks and its tooltip
  and accessible name include overdue, due-today and open totals. Board remains
  draggable, and Board and Apps still open tabs rather than plugin app destinations.
  Other plugin destinations follow the standard ones.
- **Type and alignment.** Every row is `text-nav` (13px on an 18px line, medium, muted
  until hovered or current); section labels are `text-xs`. Current is a fill, never
  an outline.
- **Profile** (after ReUI's app-shell nav-user): the avatar, name and handle, with a
  dot while an update waits or sync needs a hand. Its menu: Settings, GitHub profile,
  Theme (light, dark, system), machine sync/version/update status, and Sign out,
  which opens Settings' Account confirmation.
- **Settings in front:** the sidebar's body becomes Back and Settings' sections
  ([settings](settings.md)).

**The toggle sits beside the window's lights** (`features/shell/title-bar.tsx`), and
⌘B does the same. Collapsed, the sidebar keeps a rail with New document and Search
icons, the destination bar and the avatar menu. Mobile retains its search access.
The sidebar's edge still resizes it by dragging and with the arrow keys.

## Rejected

- The seam as the toggle, with no button: a hairline is hard to find as a control, and
  hidden, the sidebar left only a grip. A button beside the window's own controls is
  where people look for one.
- Hiding the sidebar to nothing: the destinations went with it, and the lights then
  sat over the first pane's tabs.
- The content flush beside the sidebar on one hairline: sidebar and page read as one
  surface. A panel floating on the ground tells them apart at a glance.

**Not built in the fresh sidebar:** the Pinned group and Pin to Sidebar, and folder
colours and counts in Files ([not-built](../not-built.md)).

## Code

- `apps/desktop/src/renderer/src/features/sidebar/`: `app-sidebar.tsx` (the shared
  sidebar and remembered split), `vault-switcher.tsx`, `files-section.tsx` (the
  tree and heading), `sidebar-apps.tsx` (the compact destination bar),
  `account-menu.tsx` (the profile).
- `apps/desktop/src/plugins/agent/renderer/agents/agents-sidebar.tsx` and
  `sessions/session-list.tsx`: plugin sections and the Sessions heading controls.
- `apps/desktop/src/renderer/src/features/shell/title-bar.tsx`, `app-shell.tsx`:
  the window's band, toggle and content panel.

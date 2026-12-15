# Sidebar

The sidebar is flat with the page: one ground (`--sidebar` is `--background`, so a vault
theme reaches it), with the resize hairline between them and no tint of its own. On macOS
both lay the same glass strength over the window (`--glass-ground`), so even Clear does not
make the sidebar a lighter pane. Files and agent sessions share the sidebar rather than separate modes;
compact controls leave room for their lists. Other actions are one keystroke away in
the [command menu](command-palette.md) (⌘K).

## How it works

The shell-owned sidebar slots, plugin-owned view state, responsive fallbacks and
navigation-scoped Files override follow [the sidebar hosting decision](../adr/0019-sidebar-hosting-and-navigation.md).

- **Vault switcher** (after shadcn's team switcher): the vault's initial on a tile, its
  name and owner, and a menu of vaults with Add vault. Its row is the switcher's tall
  size, so the hover fill has room around the mark.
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
  **Front page** first ([home](home.md); ⌘-click opens it beside), then
  **Mail, Calendar, Board, Apps, Meetings**, omitting unavailable features. Tooltips
  and accessible names retain each destination's label; positive unread or due counts
  remain visible, with no zero badges. A count sits on its icon's top-right corner in
  the brand's fill (`SidebarMenuBadge placement="rail"`). The icons are muted at rest
  and, under the pointer, grow a little and brighten, settling back on leave. Board's badge counts due tasks and its tooltip
  and accessible name include overdue, due-today and open totals. Board, Apps and sidebar apps open full-width destinations without adding strip
  entries or closing files. Individual vault apps remain tabs.
  Other plugin destinations follow the standard ones. A sidebar app may declare a keyboard
  shortcut; Holi omits malformed declarations and conflicts, keeping the first accepted plugin
  binding. Accepted keys appear in the app's tooltip and shortcuts dialog while its plugin runs.
  Appearance has independent, machine-local visibility switches for Board and Apps; hiding
  either removes only its sidebar and rail entry. Shortcuts, palette commands and an
  already-open destination remain available.
- **Type and alignment.** Every row is `text-nav` (13px on an 18px line, medium, muted
  until hovered or current); section labels (Files, Sessions, a settings group) are the
  `type-eyebrow` role. Current is a fill, never
  an outline.
- **Profile** (after ReUI's app-shell nav-user): the avatar, name and handle, with a
  dot while an update waits or sync needs a hand. Its menu: Settings, GitHub profile,
  Theme (light, dark, system), machine sync/version/update status, and Sign out,
  which opens Settings' Account confirmation.
- **Settings in front:** the sidebar becomes Settings' own, Back in its header row over the
  sections ([settings](settings.md)).

**The toggle sits beside the window's lights** (`features/shell/title-bar.tsx`), and
⌘B does the same. Collapsed, the sidebar keeps a rail with New document and Search
icons, the destination bar and the avatar menu. Mobile retains its search access.
The sidebar's edge still resizes it by dragging and with the arrow keys. Its expanded or
folded choice and width are machine-local and survive an app restart. Opening an app that
asks for a collapsed sidebar temporarily folds it and restores the prior state on exit,
without changing that saved choice.

**The navigation rail** is the default layout (`navigationRail`, Settings, Appearance,
"Navigation in a rail"; on, machine-local): a rail of its own
(`features/sidebar/navigation-rail.tsx`) stands before the sidebar all the time, and the
destination bar and profile leave the sidebar's foot for it. Search leads it in the brand's
fill, the one way into everything, in a cell as tall as the vault picker beside it and the
view header (`h-14`), so one rule runs under all three. Below the rule: Front page, Board,
Apps, Mail, Calendar and Meetings (Transcribe's), each tooltip with its key; holding Command
(or Ctrl off macOS) also reveals each available shortcut beside its icon until release. The profile
sits at its foot. A person rearranges the destinations by dragging one to a new place, or with ⌥↑ and
⌥↓ on the focused one; the arrangement is this machine's, for every vault
(`railOrderAtom`, `rail-order.ts`), and keeps the place of a destination a vault does not have.
Rail dragging only reorders navigation; Board cannot be dragged into tabs. Search stays
put, so it stays level with the vault picker.
There is still one sidebar: it opens and folds beside the rail, folding to nothing rather
than to a second rail, and the title band's lead spans the rail and the sidebar together.
It is machine-local because it is how one person's window is laid out. Turned off, the
destinations go back to the sidebar's foot. Mobile ignores it.

**One sidebar** serves every app (`features/sidebar/sidebar-stack.tsx`). It is a header row
(`h-14`, the view header's height, one rule under it) over a body, and what fills them follows
the actually displayed view (`sidebarFront`): the files (the vault picker over the tree and the sessions)
for notes, the board and everything else; Settings' pages with Back above them
(`features/settings/settings-nav.tsx`) for Settings; the vault apps (`features/apps/apps-sidebar.tsx`: All
apps, each app by name, the archived ones folded under their own row) for the launcher and an open
vault app; and an app's own for an app that has one (`SidebarApp.sidebar: 'own'`): Mail's account
over its mailbox menu and threads, Calendar's picker over the month and the day, Meetings' Record
over its meetings. An app keeps its state in its own view and draws its column into the header
and body places the shell lends it (`SidebarPortal`, `sidebar-hosts.tsx`), so the column and the
view stay one React tree while the sidebar's width, edge, fold and motion stay the shell's. Where
the shell lends no places (a phone, where the sidebar is a sheet) `useSidebarHosted` is false and
the app lays its column out in the view as before. `useSidebarShown(app)` adds whether the sidebar is open and that app is the effective front,
for a control an app keeps only in its column (Meetings' Record) to come back into the view while
it is folded or another sidebar is brought forward. An app may instead ask for the room (`sidebar: 'collapsed'`), and the sidebar folds while
it is in front. Asking for the files (Show vault, Reveal in Files, a folder link) brings them
forward over whatever sidebar is in front, until another view comes forward. Every sidebar stays mounted,
hidden when not in front, so a list keeps its scroll. The width is one for all of them, so each
holds at the narrowest drag (208px): Mail's tools wrap under its mailbox rather than run over it,
and Calendar's month gives up its side padding and then a little of each day
(`Calendar size="fit"`).

**Switching sidebars moves with the rail.** The next one comes in from below when it was picked
further down the rail and from above when further up (`slideFrom`, by the rail as arranged), while
the last one leaves the other way, a short slide and a fade (`motion-in-from-below`,
`motion-out-to-above` and their mirrors); the rule, the edge and the width stay still. Under
reduced motion it is a fade.

## Rejected

- The seam as the toggle, with no button: a hairline is hard to find as a control, and
  hidden, the sidebar left only a grip. A button beside the window's own controls is
  where people look for one.
- Hiding the sidebar to nothing: the destinations went with it, and the lights then
  sat over the first pane's tabs.
- A sidebar lighter than the page: shadcn's own `--sidebar` grey, which no vault theme
  reached, sat beside a near-black page as a second, unthemed surface. Flat with the page,
  the hairline and the rows' type tell them apart.

**Not built in the fresh sidebar:** the Pinned group and Pin to Sidebar, and folder
colours and counts in Files ([not-built](../not-built.md)).

## Code

- `apps/desktop/src/renderer/src/features/sidebar/`: `app-sidebar.tsx` (the shared
  sidebar and remembered split), `vault-switcher.tsx`, `files-section.tsx` (the
  tree and heading), `sidebar-apps.tsx` (the compact destination bar),
  `account-menu.tsx` (the profile).
- `apps/desktop/src/renderer/src/state/navigation-rail.ts`: rail ordering and
  machine-local destination visibility.
- `apps/desktop/src/plugins/agent/renderer/agents/agents-sidebar.tsx` and
  `sessions/session-list.tsx`: plugin sections and the Sessions heading controls.
- `apps/desktop/src/renderer/src/features/shell/title-bar.tsx`, `app-shell.tsx`:
  the window's band, toggle and content panel.

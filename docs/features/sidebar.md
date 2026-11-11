# Sidebar

The sidebar is the **panel of the app in front**: the file tree while Files is in front, a
plugin's Agents side while Agents is (where a plugin draws one), Settings' sections while Settings is. It is a card that bulges out
of the window's left edge through two concave joints, one hairline rim around the whole shape, and
the page shows above and below it. It holds the vault and that app's own list, nothing else: the
apps themselves, Search and who is signed in are in the [dock](dock.md). So everything about apps
is in one place at the window's foot, and the file tree is Files' own sidebar, easy to open and to
close. Everywhere else is one keystroke away in the [command menu](command-palette.md) (⌘K).

## How it works

- **The panel** (`AppSidebar`, `features/sidebar/app-sidebar.tsx`) holds the vault switcher, then
  the list of the app in front. Which list is `appModeAtom` (Documents or Agents), remembered
  across launches, and it follows the app in front: an effect in `app-shell.tsx` sets it from
  `listOf` (`state/app-groups.ts`) whenever the view in front changes. Files brings the files, and
  so does an empty dock, which shows a New tab's view; Agents brings the Agents side. ⇧⌘E and ⇧⌘A
  put the files or the Agents side in the panel and bring it out whatever is in front, until the
  view in front changes. A switch of list or vault cross-fades the list. The panel is 248px wide
  to begin with and resizes between 200px and 360px, by dragging its edge or with the arrow keys;
  the edge has no line of its own.
- **An app that is its view alone** (the board, Mail, a vault app, a surface's page) keeps no list
  there, so it folds the panel while it is in front, and leaving it for Files or Agents gives the
  panel back as it was (`useSidebarFold`). The machine-local `foldSidebarForApps` (Settings,
  Appearance; on) turns that fold off.
- **The shape** is one composite, `EdgeBulge` (`composites/edge-bulge.tsx`), drawn from pieces
  that never overlap (two joints, the body between them, the card), because on macOS the body is
  translucent glass and two layers of it would show as a darker patch. Where nothing else paints
  the page (the panel) it lays the page's ground around the card too. The bulge stands a step off
  the theme's sidebar colour toward its ink (`--edge-tone`), so a theme whose sidebar and page are
  alike still shows the shape; a theme that sets `--sidebar` moves it.
- **Folded**, the panel is gone to nothing and the page has the window's full width. Three things
  fold and show it: ⌘B, a press on the app in front in the dock (its filled icon, which says
  "Hide the Files sidebar" or "Show" it), and a still click on the panel's edge. While it is
  folded a small **tab** bulges out of the middle of the window's left edge over the page, through
  the same joints. It swells under the pointer, and a press brings the panel back. An app that
  folded the panel itself (a view alone, with `foldSidebarForApps` on) has no list to bring back, so the tab is not drawn
  over it; ⌘B still works there. A split view never folds the panel, whatever its members are.
  The panel fades as the page slides over it, on the drawer's own width transition.
- **The window's band** (`TitleBar`) is over all of it on macOS: 36px that hold the traffic lights
  and nothing else, and drag the window. It is not drawn in fullscreen, or on a platform that
  frames the window itself (`index.css`, Window).
- **Vault switcher** (after shadcn's team switcher), the full width of the panel: the vault's
  initial on a tile, its name, and a menu of the vaults with New vault.
- **The Agents side is a plugin's.** `RendererPlugin.agentsMode` gives a sidebar, a main view and a
  status atom. In Agents mode the sidebar body is its sidebar, and its view covers the panes, which
  stay mounted underneath so nothing open is lost. The built-in agent gives the mode without a sidebar of its own: its agents live in the dock
  ([agent sessions](agent-sessions.md)), so Agents in front is a view alone and folds the panel like the board does.
  With no plugin giving the mode the dock has no Agents of its own. **Other plugins add to it without the agent knowing them**: `RendererPlugin.agentsSlot`
  gives a row for the top group beside the Inbox (`nav`: [Automations](scheduled-agents.md)), a
  section (`sidebar`: [Holis](holis.md); both locked as **In progress** rows until they are
  finished, see [agent sessions](agent-sessions.md)) placed by its `order` (the sessions are at 100; a slot with
  none comes after them), rows in the Inbox (`inbox`), a main view for its rows, the
  mode's main view while nothing is selected (`home`, the first running slot's wins; the Inbox is
  its own row, never the home) and a status the mode's own counts in. What is shown is core's `agentsSelectionAtom`,
  `{owner, id}`, so a plugin's row opens its own view. With no slot's `home`, the home is the
  agent's own, which says no session is open there and offers one. In the shell the mode is `appModeAtom`, and it
  switches the panel only. **Agents opens tabs**
  ([tabs and split view](tabs-panes.md)): a row picked, an Inbox card or a session started is a
  session tab (in the focused member while a split is active), selected where it already is, never
  opened twice; the mode's `main` draws one tab's selection (`{selection}`), so a split can show
  two sessions. The selection follows the view in front back, so the list marks the session in
  front. + on the Agents side
  starts a session in the default agent (the mode's `newSession`), in a tab of its own; one
  started from an Agents home tab takes that tab's place. A row's menu offers Open to the side (`openTabAtom` with
  `beside`). The mode's `tabLook` names a session tab and gives its dot (working, needs you,
  done) and its mark (a Holi's face, an automation's bolt, else the agent's). The mode's views paint no ground of
  their own: on macOS the window is glass and `<main>` tints it as the vault's Transparency asks,
  so only controls, cards, menus and overlays inside them carry a background.
- **The files side** is what you pinned, then the files. The places that are not files (Board,
  Apps, Mail, Calendar) are apps in the dock ([the dock and spaces](dock.md)), and Search is
  there too: a press that opens the [command menu](command-palette.md), so there is one search and
  not two.
  - **Pinned** is absent until something is pinned. A row's context menu in the tree pins or
    unpins it (Pin to Sidebar). Pins are per vault and machine-local (local storage): what one person keeps at hand is not a decision about the vault. A pin whose path
    has gone is hidden, not removed, so an undone rename brings it back.
  - **Files** is the [file tree](file-tree.md) under a band with two controls: "+" makes a note,
    and "⋯" holds the rest (New folder, New task, what an app makes, the task-files and
    hidden-files filters as checkable rows, Collapse all). The everyday act is one press,
    everything else one menu away. A folder can be coloured on this machine, and shows how many
    files it holds ([file tree](file-tree.md)).
- **The file in front is a window** cut into the panel: its row is on the page's own ground,
  inside a rim (`TreeItemLabel`'s `current`, drawn in `index.css`), as if the page showed through
  the card. Hover is a fill on the foreground, as on every other row.
- **Type and alignment.** Every row is `text-nav` (13px on an 18px line, medium, muted until
  hovered or current), a step under body text so the chrome reads quieter than the page; section
  labels are `text-xs`. A row shows its press on pointer-down.
- **Profile**: the avatar at the dock's start, with a dot on it while an update waits or sync
  needs a hand. Its menu: Settings, the GitHub profile, Theme as a three-way pill (light, dark,
  system: the machine-local `colorScheme`; arrow keys move it), one row for the machine (sync in
  words with its glyph, the running version and an update or up-to-date mark, opening the sync and
  update panels), and Sign out, which goes to Settings' Account, where the sign-out dialog asks
  about the clones.
- **Settings in front:** the panel's body becomes Back and Settings' sections (see
  [settings](settings.md)). A folded panel opens for it, and Back or another app in front gives
  the panel its list again.
- **A narrow window** has no room for it: the panel is a sheet, opened from the header or by a
  press on the app in front in the dock, with no bulge around the list.

## Rejected

- A spine: a slim strip on the window's left edge that was always there, with a button per
  section (Vault, Agents), Search, New document and the account, and the panel bulging out of it.
  With the strip of open apps in the title band and the dock at the foot it made four bands of
  chrome, and the apps were chosen in three of them. The dock holds all of it now, and the panel
  is only the list of the app in front.
- The seam as the only toggle: a hairline is hard to find as a control. The app in front in the
  dock and the folded tab are where people look for one.
- The panel in a colour of its own, dark in a light theme: a vault's theme sets `--sidebar`, and a
  sidebar that ignored it would break every theme. It takes a step off that colour instead.
- The panel floating over the page: the file tree is used beside the document all day, so it
  pushes the page and keeps its width.
- Vault and Agents as two wide segments inside the panel: one more row of tabs, and gone with the
  panel when it folds. As apps in the dock they are always there.
- Folding the panel only for plugins' apps (Mail, Calendar): the file tree is Files' own list, so
  it has no more business beside the board or a vault app than beside Mail.

**Not built:** the Pinned group and Pin to Sidebar, and folder colours and counts in the Files
group ([not-built](../not-built.md)).

## Code

- `apps/desktop/src/renderer/src/features/sidebar/`: `app-sidebar.tsx` (the panel), `vault-switcher.tsx`, `files-section.tsx` (Files, the tree), `account-menu.tsx` (the profile, drawn in the dock).
- `apps/desktop/src/renderer/src/composites/edge-bulge.tsx`, `edge-bulge.css`: the bulge, its joints and rim, the folded tab.
- `apps/desktop/src/renderer/src/features/shell/title-bar.tsx`, `app-shell.tsx`, `use-sidebar-fold.ts`: the window's band, which list the panel holds, the fold and the folded tab.
- `apps/desktop/src/renderer/src/state/app-mode.ts`, `app-groups.ts` (`listOf`): the list, and which app keeps one.
- `apps/desktop/src/renderer/src/composites/sidebar-nav-item.tsx`, `section-label.tsx`: the shared row and label.

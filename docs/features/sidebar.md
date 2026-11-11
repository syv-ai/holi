# Sidebar

The sidebar is a **spine** with a panel bulging out of it, after the spine menu: a slim strip on
the window's left edge that is always there, and the section in front as a panel that swells out of
the spine through two concave joints, one hairline rim around the whole shape. The page shows above
and below the panel. It stays deliberately small: the sections, Search, New document and who is
signed in on the spine, and in the panel the vault and the section's own list. Everywhere else is
one keystroke away in the [command menu](command-palette.md) (⌘K).

## How it works

- **The spine** (`SidebarSpine`, `features/sidebar/sidebar-spine.tsx`) is 48px wide and holds, from
  the top: the sections (Vault, and Agents when a plugin provides that side), Search, which opens
  the command menu, and New document; at its foot the account's avatar. Every one is an icon with a
  tooltip. A section's button brings its panel out; the section whose panel is already out folds it
  away, so the spine is also the sidebar's toggle. The section is `appModeAtom`, remembered across
  launches; opening anything into the views (a note from the palette, a link, Settings) brings
  Vault back, since the views are where it opens.
- **The panel** (`AppSidebar`, `app-sidebar.tsx`) bulges out of the spine: the vault switcher, then the section's
  list. A switch of section or vault cross-fades the list.
- **The shape** is one composite, `composites/spine-bulge.tsx`, drawn from pieces that never
  overlap (two joints, the body between them, the card), because on macOS the body is translucent
  glass and two layers of it would show as a darker patch. Where nothing else paints the page (the
  panel) it lays the page's ground around the card too. The spine and what bulges out of it stand a
  step off the theme's sidebar colour toward its ink (`--spine-tone`), so a theme whose sidebar and
  page are alike still shows the shape; a theme that sets `--sidebar` moves both.
- **Folded** (⌘B, the toggle in the title band, the section's own button, or a still click on the
  panel's edge), only the spine is left, and a small **tab** bulges out of its middle over the
  page's edge, through the same joints. It swells under the pointer, and a press brings the panel
  back. The panel fades as the page slides over it, on the drawer's own width transition. The
  panel's edge has no line of its own; it still resizes by dragging, and the arrow keys.
- **Vault switcher** (after shadcn's team switcher), the full width of the panel: the vault's
  initial on a tile, its name, and a menu of the vaults with New vault.
- **The window's band** is over all of it: on macOS the traffic lights, then the sidebar's
  toggle, the rest of the row the open apps ([tabs and split view](tabs-panes.md)). Open, the band's
  lead is as wide as the sidebar, so the apps start where the page does.
- **The Agents side is a plugin's.** `RendererPlugin.agentsMode` gives a sidebar, a main view and a
  status atom. In Agents mode the sidebar body is its sidebar, and its view covers the panes, which
  stay mounted underneath so nothing open is lost. The built-in agent provides it: the Inbox, then its live background sessions under Sessions
  ([agent sessions](agent-sessions.md)); with no plugin providing it there is one section and no
  Agents button on the spine. **Other plugins add to it without the agent knowing them**: `RendererPlugin.agentsSlot`
  gives a row for the top group beside the Inbox (`nav`: [Automations](scheduled-agents.md)), a
  section (`sidebar`: [Holis](holis.md); both locked as **In progress** rows until they are
  finished, see [agent sessions](agent-sessions.md)) placed by its `order` (the sessions are at 100; a slot with
  none comes after them), rows in the Inbox (`inbox`), a main view for its rows, the
  mode's main view while nothing is selected (`home`, the first running slot's wins; the Inbox is
  its own row, never the home) and a status the mode's own counts in. What is shown is core's `agentsSelectionAtom`,
  `{owner, id}`, so a plugin's row opens its own view. With no slot's `home`, the home is the
  agent's own, which says no session is open there and offers one. In the shell the spine's Agents section is the mode
  (`appModeAtom`), and it switches the panel only. **Agents opens tabs**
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
- **Vault** is what you pinned, then the files. The places that are not files (Board, Apps, Mail,
  Calendar) are in the dock's launcher ([the dock and spaces](dock.md)), and Search is on the
  spine: a press that opens the [command menu](command-palette.md), so there is one search and not
  two.
  - **Pinned** is absent until something is pinned. A row's context menu in the tree pins or
    unpins it (Pin to Sidebar). Pins are per vault and machine-local (local storage): what one person keeps at hand is not a decision about the vault. A pin whose path
    has gone is hidden, not removed, so an undone rename brings it back.
  - **Files** is the [file tree](file-tree.md) under a band with two controls: "+" makes a note,
    and "⋯" holds the rest (New folder, New task, what an app makes, the task-files and
    hidden-files filters as checkable rows, Collapse all). The everyday act is one press,
    everything else one menu away. A folder can be coloured on this machine, and shows how many
    files it holds ([file tree](file-tree.md)).
- **The file in front is a window** cut into the panel: its row is on the page's own ground,
  inside a rim (`TreeItemLabel`'s `current`, drawn in `index.css`), as the spine menu's item in front is the
  page showing through the glass. Hover is a fill on the foreground, as on every other row.
- **Type and alignment.** Every row is `text-nav` (13px on an 18px line, medium, muted until
  hovered or current), a step under body text so the chrome reads quieter than the page; section
  labels are `text-xs`. A row shows its press on pointer-down.
- **Profile**: the avatar at the spine's foot, with a dot on it while an update waits or sync
  needs a hand. Its menu: Settings, the GitHub profile, Theme as a three-way pill (light, dark,
  system: the machine-local `colorScheme`; arrow keys move it), one row for the machine (sync in
  words with its glyph, the running version and an update or up-to-date mark, opening the sync and
  update panels), and Sign out, which goes to Settings' Account, where the sign-out dialog asks
  about the clones.
- **Settings in front:** the panel's body becomes Back and Settings' sections (see
  [settings](settings.md)). No section is marked on the spine meanwhile, and a section pressed
  leaves Settings for its list.
- **A narrow window** has no room for either: the spine and the panel are one sheet, opened from
  the header, with no bulge around the list.

## Rejected

- The seam as the only toggle: a hairline is hard to find as a control. The spine's section
  button, the tab and the button beside the window's own controls are where people look for one.
- Hiding the sidebar to nothing: the destinations went with it, and the lights then sat over the
  page's first row.
- The spine in a colour of its own, dark in a light theme as the spine menu is: a vault's theme
  sets `--sidebar`, and a sidebar that ignored it would break every theme. It takes a step off
  that colour instead.
- The panel floating over the page as the spine menu's does: the file tree is used beside the
  document all day, so it pushes the page and keeps its width.
- Vault and Agents as two wide segments inside the panel: one more row of tabs, and gone with the
  panel when it folds. On the spine they are always there.

**Not built:** the Pinned group and Pin to Sidebar, and folder colours and counts in the Files
group ([not-built](../not-built.md)).

## Code

- `apps/desktop/src/renderer/src/features/sidebar/`: `sidebar-spine.tsx` (the spine), `app-sidebar.tsx` (the panel), `vault-switcher.tsx`, `files-section.tsx` (Files, the tree), `account-menu.tsx` (the profile).
- `apps/desktop/src/renderer/src/composites/spine-bulge.tsx`, `spine-bulge.css`: the bulge, its joints and rim, the folded tab.
- `apps/desktop/src/renderer/src/features/shell/title-bar.tsx`, `app-shell.tsx`, `use-sidebar-fold.ts`: the window's band, the fold and the folded tab.
- `apps/desktop/src/renderer/src/composites/sidebar-nav-item.tsx`, `section-label.tsx`: the shared row and label.

# The dock and spaces

The foot of the window, after a desktop's dock: one band, the whole width of the window, that holds
every app, says where you are, and shows the agents at work. From its start: the account and
Search; the **apps**, open or not, the one in front with its open items beside it; the vault's
**spaces** with their agents inside them; and the **status tray**. It belongs to the shell, not to
a tab, and is the same whichever view is in front.

Everything about apps is here and nowhere else. The window's top band holds only the traffic
lights, and the sidebar is only the list of the app in front ([sidebar](sidebar.md)), so there is
one place to look for what is open and one place to open anything.

The dock replaced two things that did not hold up: a thin status bar that only reported, and the
agents' bubbles floating over the page, which could be dragged anywhere and so were never in a place
you could count on.

## Spaces

A vault's tabs are split into **spaces**: one per piece of work, each with open apps of its own.
Switching space swaps everything open in the dock and nothing in the space left behind closes, as switching
workspace does on a desktop. A vault always has one space (the first is named Main), and exactly one
is in front.

- **A press on a space's pill** brings it forward. `⌃⌥↓` and `⌃⌥↑` step to the next and the previous
  one, wrapping (arrows, since a bracket is not a key of its own on every layout).
- **+** makes a space after the one in front and asks its name in place; Enter or leaving the field
  keeps it, Escape leaves the name it was given (`Space 2`). A double press on a name, or Rename in
  the pill's menu, renames it.
- **Close space** (the pill's menu) removes the space but not its tabs: they join the space before it
  (else the one after), a split's members as tabs of their own. The last space cannot be closed.
- **A tab moves to another space** from its menu in the dock (Move to space), or by dragging it from
  the dock's apps onto the space's pill, which rings while it would take it. The space in front stays in
  front: sending a tab away is not following it.

**What is per space, and what is not.** A document, a vault app, the board and the other views can
be open in several spaces at once, each with its own place in the dock. A session and a surface tab
(a terminal, a browser page) is open in one space of the vault at most: a plugin tracks such a tab by
its id, so two of it would be two views onto one running thing. Asked to open one that another space
holds, the shell goes to that space and brings the tab forward there (`updateActive` in
`state/spaces.ts` holds the rule, so no opener has to).

**What a rename, a delete or a plugin sees.** A moved file's tab follows it in every space, and a
deleted file's tab closes in every space (`everyWorkspaceAtom`). A plugin watching its own tabs
(`surfaceTabIdsAtom`) sees them wherever they are, so a tab in a space that is not in front still
counts as open.

**Kept across restarts**, on this machine (`localStorage`, `holi.spaces.<remote>`): each space's id,
name, open tabs and the view in front. Only tabs that still mean something after a restart are stored:
documents, vault apps, the board, Apps, the graph, an app and Settings. A session's or a terminal's
process is gone by then (its orb in the dock is what reopens a session), and a New tab is not worth
keeping. What is read back is checked as outside input; anything malformed starts the vault on its
one default space. Spaces are machine-local, like the sidebar's width: how one person lays out their
work is not a decision about the vault.

## The apps

Every app has one place in the dock, open or not (`DockApps`, `features/dock/dock-apps.tsx`;
`dockApps` in `state/app-groups.ts` says which, and in what order):

- **The apps that are always there:** Files, Agents (when a plugin gives an Agents mode), Board,
  Apps (while the vault-apps part runs), and the apps plugins add (Mail, Calendar, Meetings; a
  plugin's `sidebarApps`, hidden while its `visible` says no).
- **What the person keeps** that is an app of its own: a vault app, the graph or Settings, added
  from its menu in the dock (Keep in dock) and removed from the same menu or, with nothing of it
  open, its icon's own (Remove from dock).
- **Every other open app**, in the workspace's order: a surface with pages open (the browser), a
  split view, a vault app that is not kept.

An app is its glyph (`DockItem`), with a tooltip naming it, and says how it stands:

- **Nothing open:** the icon alone. One press opens it in the space in front: Files opens a New
  tab, Agents a new session in the default agent (the Agents home when it cannot start one), and
  anything else its own tab. ⌥ opens that tab beside what is in front, and such an icon can be
  dragged into a split as a tab can.
- **Open behind another:** a dot under the icon. A press brings the app forward on the item it
  last showed.
- **In front:** the icon is filled. A collection (Files, Agents, a surface's pages) is followed by
  a segmented pill of its open items, to switch between; an app that is one view (the board, a
  split) is its pill alone. A press on the filled icon of an app that keeps a list in the sidebar (Files; Agents where a
  plugin draws an Agents side) folds or shows it ([sidebar](sidebar.md)).

The board's icon carries the count of open tasks as a badge. How the pill, an item's state, the
menus, dragging and closing work is in [tabs and split view](tabs-panes.md).

After a hairline, **shortcuts**: a document the person keeps is not an app but one item of Files,
so it stands here as a shortcut to that file. One press opens it, or comes forward to it where it
is open; it is filled while it is the view in front and has a dot while it is open in this space.
What is kept is per vault on this machine (`holi.dock.kept.<remote>`). A kept file that is renamed
or moved in Holi stays in the dock under its new path, as its tabs do (`retargetTabsAtom`). One
whose file is gone (deleted, or renamed outside Holi) is hidden rather than removed, so a file that
comes back is in the dock again.

Then **+**, a New tab (⌘T; a session while the sidebar is on Agents), and **⋮**: Split view,
Separate (with a split in front), Reopen closed tab and Close all tabs.

**Before the apps**, at the dock's start: the account's avatar, whose menu is the profile
([sidebar](sidebar.md)), and **Search** (⌘K), which opens the
[command menu](command-palette.md).

## Agents in the dock

Every open session is an **orb inside the pill of the space it sits in**. An orb never rests anywhere
else, so the agents working on a piece of work are always in the same place, next to its name.

- **One press** opens the session's small chat just above the dock, over the orb: what you asked
  last, its reply or what it is doing now, a field to reply, and Archive once it has finished.
  Waiting on you, it offers Answer, which shows its terminal in the card.
- **Two presses** open it as a tab.
- **A drag** moves it to another space: while an orb is dragged, every other space shows a dashed
  place where it would land, which fills under the pointer. Let go anywhere else and it stays where
  it was. Its menu has the same move (Move to space), with the session's other actions (rename,
  archive, restart, delete…).
- A space shows four orbs; the rest are a `+N` that opens History.

**Which space a session sits in.** The space in front when the session is first seen: describe a task
in Research and its orb appears in Research. It stays there until it is moved, across restarts
(`holi.agent-dock.spaces`, row key → space id). Nothing takes an open row out of a space
automatically; one whose space has been closed is drawn in the vault's first space. The record holds
300 rows, and past that the oldest rows that are no longer open are forgotten. Where the orb sits
and where the session's tab is open are independent: the orb is where the work belongs, the tab is
where you are reading it.

**The tray's two.** At the start of the status tray, **New task** (`⌘J`): one field, Enter starts a
session in the default agent with the description as its first turn, and the card stays on that
session. **Inbox**, with the count of what waits on you, opens the panel that also holds History and
More (Memory, and what other plugins add to the Agents slot).

A machine that would rather not have agents in the dock turns it off with the agent's `dock`
setting; `⌘J` then opens History in a tab.

## The status tray

What the status bar held, at the dock's end: plugins' items (`statusItems`: the agent's two above),
the branch with its picker, sync (behind and ahead, the state when it wants you), and the Terminal
and Output toggles. Each is a small ghost button with a tooltip. The words give way before the
controls do: `Synced 2m ago` and the toggles' names are drawn only while the dock is wide enough, the
toggles' glyphs always. See [status tray and bottom panel](status-bar.md) for what each says.

## How it is built

- **State.** `state/spaces.ts` holds the rules as pure functions over a `VaultSpaces` (`{spaces,
active}`, each space `{id, name, ws}` with a `ShellWorkspace`). `state/shell-tabs.ts` owns each
  vault's spaces and has the one writer (`updateSpacesAtom`). `shellWorkspaceAtom` is the active
  space's workspace, so the dock's apps, the splits and every opener work on the space in front without
  knowing spaces exist.
- **The band** is `features/dock/dock.tsx`: a 48px `footer` on the chrome's glass
  (`data-slot="app-chrome"`), at the foot of the window under the sidebar, every view, split, the
  bottom panel and the drawers. In a narrow window (the mobile layout) the tray holds only what
  plugins add, and nothing in the dock drags.
- **The plugin seam.** Core draws the pills and knows nothing of sessions: the Agents mode gives it
  one component, `agentsMode.spaceAgents`, drawn inside each pill with the space's id, and each pill
  carries `data-space`, which is how a dragged orb finds the space under the pointer. The agent reads
  the spaces through `spaceListAtom` (`@/plugin-api`: the ids, names and which is in front). Its
  cards open in the layer plugins float over the views (`floating`), which ends at the dock's top
  edge.

## Rules

- An orb rests only inside a space. There is no free position to remember, restore or collide with
  the page.
- A session or surface tab is open once per vault; everything else is per space.
- Closing a space never closes a tab.
- Only what survives a restart is stored, and what is read back is validated.
- An app has one place in the dock, open or not. Nothing else in the window opens or switches
  apps.
- An app or a shortcut that is not in front is a place, not an action: a press opens its tab or
  brings it forward.

## Rejected

- **The open apps as a strip in the title band, with a launcher of places in the dock:** an app
  then stood in two rows, one to open it and one to switch to it, and the sidebar's sections were
  a third. With the sidebar's spine that was four bands of chrome around the page. One row at the
  foot holds an app whether it is open or not.
- **Free-floating agent bubbles** (what this replaced): any position is as good as another, so there
  was nowhere to look for an agent, and a bubble over the page had to step aside from what was under
  it.
- **Preset snap positions for the bubbles** (corners and edges): tidier, but still a second place to
  look, unrelated to the work the agent is doing. The space is the preset position.
- **Calling a space a project:** a project is the vault ([glossary](../glossary.md)).
- **Syncing spaces through the vault:** they would then move under a teammate's hands. Sharing a
  layout is a different feature (see [not built](../not-built.md)).
- **Following an orb's space with its tab** (move the orb, move the tab): the two answer different
  questions, and a tab moving on its own is a surprise.
- **Persisting session and terminal tabs:** their processes do not survive a restart, and a tab that
  reopens onto nothing is worse than an orb that reopens the session when pressed.

## Code

- `apps/desktop/src/renderer/src/state/spaces.ts`, `shell-tabs.ts`, `dock-kept.ts`, `app-groups.ts`
  (`dockApps`)
- `apps/desktop/src/renderer/src/features/dock/`: `dock.tsx`, `dock-apps.tsx`, `use-dock-apps.ts`, `dock-item.tsx`,
  `space-switcher.tsx`
- `apps/desktop/src/renderer/src/features/sidebar/account-menu.tsx`: the account, at the dock's start
- `apps/desktop/src/renderer/src/features/status-bar/status-bar.tsx`: `StatusTray`
- `apps/desktop/src/renderer/src/features/shell/tab-place-items.tsx`: Move to space, Keep in dock
- `apps/desktop/src/plugins/agent/renderer/dock/`: `space-agents.tsx`, `space-members.ts`,
  `agent-tray.tsx`, `agent-dock.tsx` (the cards' layer), `chat-card.tsx`, `dock-panels.tsx`,
  `dock.css`

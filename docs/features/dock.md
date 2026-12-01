# The dock

The foot of the window, after a desktop's dock: one band, the whole width of the window, that holds
every app, says where you are, and shows the agents at work. From its start: the account and
Search; the **apps**, open or not, the one in front with its open items beside it; the agents'
**chat heads**; and the **status tray**. It belongs to the shell, not to a tab, and is the same
whichever view is in front.

Everything about apps is here and nowhere else. The window's top band holds only the traffic
lights, and the sidebar is only the list of the app in front ([sidebar](sidebar.md)), so there is
one place to look for what is open and one place to open anything.

The dock replaced two things that did not hold up: a thin status bar that only reported, and the
agents' bubbles floating over the page, which could be dragged anywhere and so were never in a place
you could count on.

A vault has one set of tabs, kept on this machine across restarts ([tabs and split
view](tabs-panes.md), Persistence).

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

- **Nothing open:** the icon alone. One press opens it: Files opens a New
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
is open; it is filled while it is the view in front and has a dot while it is open behind another.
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

Every open session is a **chat head** in the dock, between the apps and the status tray, after a
phone's chat heads: one orb per conversation, each working on its own, each a press away. Most work
with an agent is "describe a task, glance at the answer, clear it away", and the heads are built for
that rather than for reading a whole terminal.

- **One press** opens the session's small chat just above the dock, over its head: what you asked
  last, its reply or what it is doing now, a field to reply, and Archive once it has finished.
  Waiting on you, it offers Answer, which shows its terminal in the card. A session that no longer
  runs (Holi restarted, or it was stopped) opens its chat too, with what it said last and
  **Resume**, which starts it again in the background so the card takes replies again.
- **Two presses**, or ⤢ in the chat, open it as a tab, for when a glance is not enough.
- **Dragged onto Archive**, which shows above the dock while a head is dragged, it is archived, as a
  finished conversation is cleared off a phone: it leaves the dock for History, and what it ran
  stops. Let go anywhere else and it stays. Its menu has Archive too, with the session's other
  actions (rename, restart, delete…).
- **A bubble** goes up over a head when its session finishes a turn (the first line of its reply)
  or comes to wait on you (what it waits on). A press on it opens the chat; it goes by itself after
  a few seconds, and the head keeps its state either way. None goes up for a session whose chat is
  open, or for what was already so when Holi opened.
- **Order.** A head that opens joins at the end, nearest the tray, so the heads already there never
  move under the pointer. The order lasts for the run of Holi; after a restart the heads start in
  the Sessions list's order (what needs you first, then the most recent).
- The dock shows six heads; the rest are a `+N` that opens History. Past six, what needs you and
  what finished unread show before what works or idles, so the count never hides something
  waiting.

**Banners and the Inbox open the chat too.** A notification banner's click, or a session's entry in
the Inbox, opens that session's small chat over its head while it has one, and a tab only when it
is not in the dock ([agent inbox](agent-inbox.md)).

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

- **State.** `state/shell-tabs.ts` owns each vault's one workspace (a `ShellWorkspace`) and has the
  one writer (`updateWorkspaceAtom`), which also stores it (`state/stored-tabs.ts`).
  `shellWorkspaceAtom` is the open vault's workspace, which the dock's apps, the splits and every
  opener work on.
- **The band** is `features/dock/dock.tsx`: a 48px `footer` on the chrome's glass
  (`data-slot="app-chrome"`), at the foot of the window under the sidebar, every view, split, the
  bottom panel and the drawers. In a narrow window (the mobile layout) the tray holds only what
  plugins add, and nothing in the dock drags.
- **The plugin seam.** Core knows nothing of sessions: the Agents mode gives it one component,
  `agentsMode.dockAgents`, the agents' chat heads, drawn between the apps and the status tray, and
  nothing there when no plugin gives one. The agent's cards open in the layer plugins float over
  the views (`floating`), which ends at the dock's top edge.

## Rules

- A chat head rests only in the dock. Dragging one archives it or does nothing; there is no
  position to remember.
- A press on a head, a banner or an Inbox entry opens the small chat; only a double press or ⤢
  opens a tab.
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
  look, unrelated to the work the agent is doing. The dock is the preset position.
- **Spaces** (named groups of tabs, each with its agents inside it, switched like a desktop's
  workspaces): one more thing to arrange before getting to the work, and agents filed by space
  were harder to find than one list of them.
- **Syncing the open tabs through the vault:** they would then move under a teammate's hands.
- **Persisting session and terminal tabs:** their processes do not survive a restart, and a tab that
  reopens onto nothing is worse than a chat head that reopens the session when pressed.

## Code

- `apps/desktop/src/renderer/src/state/shell-tabs.ts`, `stored-tabs.ts`, `dock-kept.ts`,
  `app-groups.ts` (`dockApps`)
- `apps/desktop/src/renderer/src/features/dock/`: `dock.tsx`, `dock-apps.tsx`, `use-dock-apps.ts`,
  `dock-item.tsx`
- `apps/desktop/src/renderer/src/features/sidebar/account-menu.tsx`: the account, at the dock's start
- `apps/desktop/src/renderer/src/features/status-bar/status-bar.tsx`: `StatusTray`
- `apps/desktop/src/renderer/src/features/shell/tab-place-items.tsx`: Keep in dock
- `apps/desktop/src/plugins/agent/renderer/dock/`: `dock-heads.tsx`, `heads.ts` (the heads' rules),
  `head-bubble.tsx`, `agent-tray.tsx`, `agent-dock.tsx` (the cards' layer), `chat-card.tsx`, `dock-panels.tsx`, `dock.css`

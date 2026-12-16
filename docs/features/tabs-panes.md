# Tabs and split view

The title band's tab strip holds the regular workspace: documents, individual vault
apps, New tabs, agent sessions and Agents home, Settings, Graph and Catch up. A
**split view** is one strip entry holding two to four regular views side by side.

Board, the Apps launcher and sidebar apps such as Mail, Calendar and Meetings are
**destinations**, not strip entries. A destination fills the content area while the
regular strip stays visible with no selected entry. Visiting it preserves the saved
workspace, including its active entry, split widths and focus, order, sticky state
and history. Selecting even the previously active entry returns to that workspace.
See [ADR 0022](../adr/0022-workspace-destinations.md).

## How it works

**A tab is a typed descriptor** (`state/tab-descriptor.ts`): `doc {path}`, `vault-app {path}`,
`board`, `new {n}`, `agents-home`, `session {owner, id}`, `app {id}`, `surface {surface, id}` or
`settings`. The shell
keeps it as one stable string key, so tab lists are plain arrays and a key can sit in a DOM
attribute. A document's key is its vault path as it is, so a path is its own tab id across the
tree, the shell and an open request; a vault app is its bundle's path (the `.app` suffix says
which). Every other view is `holi:<kind>` with its parts: `holi:board`, `holi:new:3`,
`holi:agents`, `holi:settings`, `holi:app:mail`, `holi:session:<owner>:<id>` (the id may hold
colons), `holi:surface:<surface>[:<id>]`. A document whose path would read as one of those (it starts with `holi:`, or ends in
`.app`) is `holi:doc:<path>`, so every descriptor survives the trip. Settings is one tab, ever: its
section is the nav's own state (`settingsSectionAtom`).

**A vault path opens as the tab its claims say** (`shellTabForPathAtom` in `state/surfaces.ts`):
a directory a plugin's folder claim makes one document, such as a community plugin's deck, is
`surface {surface, id: path}`; a vault app stays `vault-app`, which draws its header around the
`app` surface; anything else is a `doc`. The tree, ⌘K and a plugin's open request all go through
it. A folder document's tab follows its entry file when the folder moves, and only to a
directory its claim still matches, and closes when the folder is deleted.

**The workspace** (`state/shell-workspace.ts`) is pure functions over
`{entries, active, destination, closed, seq, recent, sticky}`. An entry is a single view (its tab
key) or a split `{id, views, shares, focused}`: two to four keys, each member's
share of the width, and the focused member. A split's id is `holi:split:<n>`, a
`holi:` key no tab kind parses, so it never meets a tab key; `active` is a tab's
key or a split's id. `sticky` holds sticky view keys. `state/shell-tabs.ts` restores
and keeps one machine-local workspace per vault: switching vaults shows that
vault's tabs and coming back finds them. `recent` is the open entries'
ids, the active one first and then each by when it was last active: every write of the workspace
goes through that atom, which brings it up to date (`trackRecent`). Destination visits share that
history, so closing the active tab returns to the most recently active still-open tab or destination;
closed entries are skipped. Ctrl-Tab continues to cycle regular entries by their relative recency. A plugin opens a tab through
`openTabAtom` (`@/plugin-api`) with a descriptor, and `{beside: true}` makes a split of the active
tab and it, or adds it to the active split.

**A plugin hears its tabs from the same strip** (`state/surfaces.ts`): `surfaceTabIdsAtom(surface,
remote)` lists the ids of a surface's open tabs (a vault app's tab is the `app` surface's, by its
bundle), `activeSurfaceIdAtom(surface)` is the view in front when it is one of them, and
`closeSurfaceTabsAtom` and `closeSurfaceTabAtom` close them. A plugin watching for closes reads its
own vault's strip by passing its remote, because the strip changes with the vault before the
plugin's `vault()` is torn down; read through the open vault instead, a switch would look like
every tab closing. So closing an agent or browser tab from the strip or with ⌘W detaches its
terminal or closes its page, an exited terminal's or a gone page's tab leaves the strip, and a
vault switch does neither. A plugin opens a document through `openDocumentAtom`, which the shell
answers.

**The view in front** is `focusedView(workspace)`: the destination, otherwise the
active regular tab or focused split member. `presentedEntry` describes the actual
layout; `activeEntry`, `focusedTab` and `allTabs` describe the saved regular workspace.
The sidebar, UI focus reports and Updated badges follow actual presentation. Hidden
files remain open, not shown. Visiting a destination does not clear a hidden session's
selection or detach its terminal. ⌘W on a destination returns to the saved workspace
without closing or flushing hidden tabs. Explicit strip closes retain their save and
split-confirmation guards. Settings Back restores the destination it was opened from.

**What each tab shows** is one switch, `TabView`: the New tab's empty view (also an empty
strip's), the board, Settings (its nav in the sidebar while it is the view in front and the
sidebar is open, inline otherwise), a sidebar app's view, the Agents mode's `main` for a
session or the home, the `app` surface for a vault app, and the document editor for a
document. Views mount lazily when first displayed. The shell retains selected views by
policy—including markdown documents, core text files, graph, board, Settings and launchers—or
by explicit opt-in from a surface, app, file claim or agent session mode. A retained view
stays mounted while its regular tab is open in the same vault. Visited destinations
use the same hosts without needing a workspace entry: Board and launchers follow
shell policy, sidebar apps opt in with `keepMounted`. Their domain state stays in
one view tree, including Mail's selection, scrolling and unsent reply. When hidden, it is parked; a split
member can be displayed without being focused, so hidden, displayed and focused are distinct
states. Closing a regular tab, removing its retaining claim, surface or app contribution, or
leaving the vault disposes the view. Disabling an app disposes its domain view; a
still-selected destination shows the not-running fallback, and reenabling mounts fresh. This preserves the mounted view instance; it is not a file-content cache.
Browser tabs and the agent's terminal surfaces opt in. Agent session tabs use the separate
`session` descriptor and are retained when their agent-mode policy opts in. The terminal
host/cache and PTY attachment behavior are unchanged. Views not retained by shell policy or
an opt-in still unmount when left.

**Sessions are tabs** ([sidebar](sidebar.md)): the Agents mode's selection opens or selects a
session tab, and the view in front writes the selection back, so inside a split the selection
follows the focused member. A tab's title, mark and state dot come from the mode's `tabLook`.

**Sidebar apps are destinations.** Mail, Calendar and Meetings keep their own behaviour. While one is in front, by the rail, footer, palette or a shortcut, the shell's one sidebar shows that app's column in place of the files ([sidebar](sidebar.md), One sidebar), and any other tab gives the files back. An app may instead ask for the room (`SidebarApp.sidebar: 'collapsed'`): the sidebar folds away while it is in front, to nothing beside the navigation rail and to the sidebar's rail without it, and leaving gives it back as it was.

## The strip

The strip (`features/shell/tab-strip.tsx`) rides in the title band always, split or not.
An ordinary tab is a pill: its mark, its title, × on hover. The tab in front carries a fill
clearly heavier than a hover's. Ordinary tabs are as wide as their title, up to 240px
(`max-w-60`), while they fit, and
as more open they shrink, browser-style, down to 112px (`min-w-28`), which still shows the
mark and the start of the title; only then does the strip scroll. A split is one wider pill
(240px for two members, 320px for three or four), shrinking in the same proportion down to its own
floor (176px, 240px). The widths are CSS (each entry's width and min-width in a shrinking flex
row), not measured. An ordinary split's pill holds each member's mark and title side by side, a hairline between them, truncating evenly; with the split active the focused
member's title has the full weight and the others are muted. Clicking the pill selects the split;
clicking a member inside it selects the split focused on that member. + opens a New tab (⌘T), or
while the sidebar is on Agents starts a session in the default agent, in a tab of its own. ⌘T
opens New task instead when Planning is the focused, visible view; hidden or unfocused retained
Planning views do not claim it ([keyboard shortcuts](keyboard-shortcuts.md)).

**An ordinary tab says its state** in a badge at its end, which gives way to × on hover: a session's
Working (a spinner, still under reduced motion), Needs you, or Done (unread), and a
document's **Updated** when its text changed while another tab was in front, until it is looked
at (`state/doc-changes.ts`). The file's time is only the cue to read it: leaving a document
writes its pending edits and the commit's tidy rewrites it seconds later, so the text is compared,
both sides tidied, against what the view last showed. A tab not shown since it opened compares
against the file as first read. A split's members have no room for a badge, so each shows its
state as a dot on its mark.

**The count.** When the strip holds more entries than it has room to show, a muted `text-xs` ghost
button between the strip and its + says how many are open (`12 tabs`), a split counting as one;
clicking it opens the switcher (below). While every tab is in sight it says nothing. A `ResizeObserver` on the strip and its entries compares what it holds with
what it shows, so a window resize or a tab opening brings the count in or out.

Hold the platform's primary modifier (⌘ on Mac, Ctrl elsewhere) to show numbered shortcut caps on
addressable entries. Up to eight entries are numbered 1–N; with nine or more, the first eight are
1–8 and the last is 9, leaving intervening entries unnumbered. A split is one entry. The caps track
the strip's current order and disappear on modifier release, window blur or document hiding.
The existing primary-modifier+digit shortcuts select entries 1–8 or the last entry with 9.

**The switcher.** Hold ⌃ and press Tab: a list of the strip's entries hangs under the strip, each
with its mark and title as the strip draws them (a split's members side by side), most recently
used first (`entriesByRecency`), with the tab used before this one selected. From a
destination the first choice is the most recently used regular workspace entry. Each further Tab walks
further back, ⇧Tab comes forward, both wrapping; letting go of ⌃ opens the entry selected, so a
quick ⌃Tab goes back to the tab you were just in. Escape, a click outside or the window losing
focus cancels. Pressing a row opens it (on pointerdown, as ⌃ is still held and a Mac makes a
⌃-click a secondary click); the pointer does not move the selection. A tab closed while switching
opens nothing. Run from the Keyboard shortcuts dialog, where ⌃ is not held, it goes to the tab used
before at once. Opened by a click on the count, the list is pinned: letting go of ⌃ opens nothing,
the arrows move the selection and Enter opens it, a row pressed opens that one, and Escape, a click
outside or the count again closes it. The mechanics are one pure function (`features/shell/tab-switch.ts`); the list is a
stock `Popover` holding a `Command` list (`tab-switcher.tsx`) that takes no focus, so focus stays in
the editor or terminal it was in. ⌃Tab reaches it from there because its row runs before the
focused widget sees the key ([keyboard shortcuts](keyboard-shortcuts.md)).

Entries drag along the strip to reorder (a hairline marks where it would land). Drag an entry
over the middle half of another pill to combine; the outer quarters still reorder. A whole split
pill moves its group, while dragging one member's subsection moves only that view. The target
pill previews the target-first result without changing the workspace. Drop commits it; a closed
source, removed target, cross-vault gesture, self-drop, duplicate member, or result over four
views is rejected. When a center combine is ineligible, that area falls back to strip reordering.
Leaving the strip, ending or cancelling the native drag clears the preview without committing.
A successful combine focuses the dragged view (the first member when a group is dragged) and
shares the available width evenly across the resulting members, like other split creation.

**Sticky tabs.** Right-click **Make sticky** keeps a view compact at the left of
its vault's strip; **Make non-sticky** returns it to the start of the ordinary
section. Sticky entries show their marks, with full accessible names and tooltips,
and have no close button. A split containing any sticky member is a compact sticky
entry too. Its menu toggles the whole group; a member's menu toggles that member.
Sticky state follows views through splitting, combining and separating. Dragging
reorders within the sticky or ordinary section; ordinary entries never precede
sticky ones. Making another entry sticky appends it to the sticky section.

A tab's right-click menu also offers **Open in split view**, Start session with this context
on a document or vault app ([agent sessions](agent-sessions.md); a split's, with every file it
shows, or the right-clicked member's), **Close**, Close others, Close tabs to the right and
Reopen closed tab. A split's offers **Separate**
and the same closes. The strip's ⋯ holds Split view, Separate (with a split active),
Reopen closed tab and Close all tabs.

**Opening.** A view already open is selected where it is: its tab, or its split with it focused.
Otherwise:

- from an ordinary New tab it takes that tab's place, as in a browser, whether
  the New tab is a tab or a split's focused member (so ⌘\ on a split, then a click
  in the sidebar, makes a third side), and a session started from an ordinary
  Agents home takes the home's place; sticky launchers keep their place;
- else it opens as a tab after the active entry. A plain open never changes a split: a click in
  the sidebar while one is up opening into it swapped out half of what you were looking at.
  Joining a split is its own gesture: ⌥-click, Open in split view (a tab's menu, or a file
  row's in the tree), ⌘\, or a drop on a member's edge.

**Closing.** The normal close shortcut and native menu leave a sticky view open.
Bulk closes preserve every entry containing a sticky member. The right-click
**Close** action deliberately closes a sticky view or group, keeping the normal
save and split-confirmation workflow; an explicitly closed view reopens ordinary.
Authoritative removal and deliberate surface-close actions can still remove
sticky tabs; disabling a plugin may leave a not-running placeholder.

Closing an active regular entry returns to the most recently active surviving tab or destination, skipping closed entries. The saved regular selection remains valid when a destination is restored, so closing the destination can still return to the workspace. Closing a background tab never changes the displayed destination. Closing a split member keeps the remaining split displayed; a 2-split turns back into a tab of the one left.
Closing a split's pill closes all its members; Reopen closed tab (⇧⌘T, the last closed first,
skipping New tabs) brings a closed split back as the split it was, with its widths, less any view
open elsewhere by then. Closing a tab of a running session only detaches: the session runs on.

## Split view

**Making one.** Destinations cannot be split, combined, dragged into the strip or
used as drop targets. Split-only shortcuts do nothing while one is displayed. A
regular file opened from a destination, including a Board task, returns to its
existing regular tab or opens an ordinary tab; it does not split the hidden workspace.
⌥-click (or ⌥↩) anything that opens a tab, a document in the files tree, a
session in the Agents sidebar, a search result, a link, and it opens beside what is in front
instead of in its place (`state/alt-open.ts`: a capture listener notes whether ⌥ was held, and
the open asks within the same moment). ⌘\ on a tab makes a split of that tab and a New tab on its right, focused (on a
split with room, a New tab joins it). A tab's **Open in split view** makes a split of the active
tab and that tab, whose own entry goes. Dragging a strip tab, or a row of the sidebar, onto the content
opens a gap where it would land and drops it there (Drag targets, below); dropping it in a member's
middle replaces that member, which gets a tab of its own. The tab in front dropped on its own left or right half splits
there with its neighbour in the strip (the one before it, else after it), or with a New tab when it
is the only tab. Inside one split, a member dragged from the pill onto another swaps the two, or on
an edge reorders them. A split holds four views at most: at four, the edges replace instead of
splitting. A view is open once: putting it into a split takes it out of its tab
or its other split, as two editors on one document would race two autosaves.

**Leaving one.** Right-clicking a member's part of the split's pill offers **Move out of split**
(it becomes its own tab, after the split), **Replace with New tab** (a New tab in its place, the
old view keeping a tab) and Close. Dragging a member's part of the pill along the strip moves it
out there. **Separate** (⇧⌘\, or the
pill's menu) turns every member back into its own tab, in place.

**The look.** No cards and no ground change: the members sit edge to edge, square, on `main`'s own
background and glass tint, exactly as a single tab. Between two members is a 1px `bg-border` line,
full height, which is the resize handle: it reaches 4px either side for the pointer, shows a
`col-resize` cursor, and turns `bg-ring` on hover, keyboard focus and while dragging
(`transition-colors`). **A member has no header of its own**: a document's or a session's own top row is its header, and a second bar above it read as two headers that disagreed.
The pill in the strip names the members, and its menu moves and closes them. **The focused member**
(where an open lands) has a 1px `bg-ring` line along its top edge, and its part of the pill is at
the foreground's full weight, the others' muted. Clicking or focusing anywhere in a member focuses
it.

**Keys.** ⌘\ split view, ⇧⌘\ separate, ⌃⌥→ / ⌃⌥← focus the next or previous member, ⌘W closes the
focused ordinary member inside a split and the ordinary tab otherwise; sticky
views stay open ([keyboard shortcuts](keyboard-shortcuts.md)).
The tab switcher (⌃Tab, ⌃⇧Tab) and ⌘1–9 go over strip entries, a split counting as one.

**motion-panels** (MIT, Valerii Strilets; `components/ui/motion-panels.tsx` is its shadcn item)
lays the views out in `features/shell/split-view.tsx`. Its group holds one panel that fills and sized panels around
it, so the layout follows the count: one view fills; two are filling then sized;
three are sized, filling, sized; four are sized, filling, sized, sized. A sized member is a percentage of the area and follows a
window resize; drag, the arrow keys (Shift for bigger steps), Home and End resize it, and a double
click resets it. The separator is the library's, `role="separator"` with `aria-orientation` and a
"Resize view" label.

**A view never remounts when the layout changes.** Each view renders through a portal into a host
element of its own, keyed on its tab key, and whichever slot holds it adopts the host: a tab made
to a split, or a split closed back into a tab, keeps its composer or its document. Connected hosts
move with Chromium's state-preserving `moveBefore`, preserving the live document and its scroll
position. When a `keepMounted` surface leaves the visible layout, its host moves into the inert,
visually hidden parking area at its last viewport size; returning removes those temporary size
constraints. Hidden retained hosts cannot keep keyboard focus: the shell returns focus to a visible
control, including when a remote iframe changes focus without a parent-frame event.

**Opening and closing fold**, within one split, by motion-panels' own collapse: a member arriving
in a sized slot mounts folded and opens; one leaving a sized slot stays as an empty ghost while it
folds. The filling slot cannot fold, so a member arriving or leaving there lands at once. Selecting
another entry is not a fold: its views just land. The library folds instantly under reduced motion,
inside `MotionConfig reducedMotion="user"`.

**Drag targets: the views make room.** A strip tab, a member's part of a pill, or a sidebar row
drags (native drag, its own MIME type `application/x-holi-tab`, so nothing else takes it). While
one is dragged, one transparent catcher lies over the whole content (a view may be an iframe or a
terminal, which would swallow the drag), and the views shrink to open a gap where the dragged
view would land, its mark and title in it on `bg-muted/40` inside a dashed hairline. Where the
pointer is decides (`slotAt` in `use-tab-drag.ts`), against the members' edges as the drag found
them, so the zones never move under the pointer while the views resize:

- **one view**: its left half opens the gap on the left, its right half on the right; there is no
  middle, as a single view's middle would take nothing;
- **two or three**: each member's outer thirds open the gap at that edge (the gap between two
  members is both neighbours' facing thirds), its middle third **replaces** it: the member is
  covered by the dragged view's label, lit by a ring, and nothing slides;
- **four** (full): every member is a replace target, whole; nothing slides.

The gap is the share the newcomer gets, `1 / (count + 1)`, at the place the drop puts it
(`insertIntoActive`); every member shrinks to `count / (count + 1)` of its width, into exactly the
span the drop gives it, so nothing leaves the screen and nothing jumps on drop. It is a real resize
(`left` and `width`, the house curve, 200ms; the panels let their members out for the drag, as the
library clips): a view reflows, which is what shows where it will sit. A view is laid out again
only when the slot under the pointer changes, as dragover sets state only then. Moving across moves
the gap there; leaving the content or cancelling gives every view its width back. The drop lands the layout at once, on a panel group
mounted afresh (the views keep their hosts), and the widths it placed are not reseeded from the
remembered ones. Under reduced motion the gap simply appears.

The tab in front dragged onto its own view opens the gap on that side and shows its strip
neighbour filling the rest, which is where it splits. A member dragged inside its own split moves:
a line marks where it would go, its own place dimmed, and its middle third swaps it with another.
A view dragged from the sidebar (a document or a vault app from the files sidebar, a
session or a Holi from the Agents sidebar) opens in that place, or moves there when it is open
already; dropped on the strip it opens as a tab at that place. A file row keeps its own drag into
folders: the tab's type joins the tree's data in the same dragstart. A drop that would change
nothing is refused. The menus and ⌥-click are the keyboard's way to the same places.

**Persistence.** Each vault's open tabs, strip order, sticky state, active entry,
split membership, focused member, proportions and selected destination restore after
restart. Legacy destination tabs and destination split members migrate out of the
strip without discarding the remaining regular members. Sidebar surface aliases
resolve to app destinations when their contributions are available. Workspace
metadata lives in this machine's app profile (`localStorage`), keyed by the vault's
GitHub remote, never in the synced vault. Editor buffers and closed-tab history
are not stored there. Restored proportions are not overwritten by the remembered
per-count widths used for new splits.

Restored views wait for initial vault and plugin-settings readiness. Existing
editors stay mounted during temporary same-vault recovery so a failed save does
not discard their buffers; newly opened views still wait for readiness. Terminal
cleanup waits for an authoritative session list before removing missing sessions.

## The arcade

After MonoCode's grid arcade (MIT, see `composites/arcade/LICENSE`). Behind
the fresh shell's empty view (`features/shell/new-tab-view.tsx`, a New tab) lies a dot grid where the vault's
Holis play Paper run by themselves: papers (documents and tasks) land on the board, each Holi
picks them up into a stack that trails behind it and files them in the outbox, saying so in a
speech bubble in its own voice, and merge conflicts wander about and scatter a stack they touch.
The cast is the vault's Holis by persona and colour, which the holis plugin contributes through
the `arcadeCast` plugin slot; with none (or the plugin off) a default cast plays. Content wins: idle, the
board melts into the pane (dimmed, slightly blurred, holding only the pane's top two-fifths and
fading out at their foot as the files sidebar's rows do, so the content below is never on the game,
and masked away at the sides),
takes no pointer, dims to a whisper under the logo (anything marked `data-arcade-keepout`) and puts
nothing there, and is gone below a 48rem pane, before the logo goes. MonoCode's take-control pill
(`Take control · Paper run`) sits in the band under the content, never over a row, and shows
while the pointer is on the board's free ground or on keyboard focus. Taking control hands the
first Holi to the arrow keys or WASD, and the board covers the pane (the sidebar and title stay)
at full brightness, with a thin HUD along its top: the score, the speed and Release (Esc); the
content goes `inert`. A bigger stack filed at once scores more (1 + 2 + … + n). Only Escape or
Release ends a game, and focus goes back to the pill. It never moves on its own under reduced
motion, and its loop parks while the view is hidden or off screen. `gridArcade` (Settings,
Appearance; machine-local, on by default) turns it off.

**The scoreboard.** A run that ends on a new personal best at its speed is committed to
`.holi/arcade/scores/<login>.json`, so the team plays against each other. Each player has a file of
their own, written only by their machines, so two records set at once never conflict and never
pause sync; an ordinary run writes nothing. A run counts at the slowest speed it was played at, so
switching to Fast for the finish is no Fast run. While playing, the board beside the game shows the
top five at that speed, the player's own row marked and their place under the cut, with the run in
play ranked live. Sign-in and adding a vault run the same board as background only
(`ScreenArcade`): no vault, no scoreboard.

## Rules

- A view is open once: as a tab, or as one member of one split. Every opener selects it where it
  is; putting it into a split takes it out of where it was.
- A split is one strip entry. Selecting any other entry shows that view alone; the split stays.
- A plain open beside an active split is a new tab after it; only a New tab member is filled.
- Every workspace function returns the same workspace for a no-op, so a caller can tell. A drop
  target asks `dropTab` (or the strip `dropOnStrip`) whether a drop would change anything before
  it takes one.
- A view's content renders through its own host, never as a child of a layout slot, or a layout
  change remounts it.
- `useSessionTabs` remembers the selection it last wrote, so its own writes never open a tab.
- Retained open views preserve their mounted instances across tab switches. After disposal,
  a document or code file can restore its caret and scroll from lightweight per-vault/path
  position memory (`state/view-memory.ts`). This lasts for the app's lifetime and never goes
  to disk; it is separate from retaining a mounted view. A Holi link to a heading lands on
  the heading instead.

## Rejected

- Each pane owning its own tab list (the earlier shell): splitting made the window panes, and every
  other tab disappeared into one of them.
- Duplicating a tab on split (VS Code, Obsidian): breaks one editor per document.
- Opening from the tree as a new entry while a split is active: Arc keeps a link followed in a
  split member in that member, and a new entry would hide the split the user is working in.
- Sliding the views apart with transforms for the preview: a single view slid half off the screen
  before the drop shrank it; the views resize instead.
- Cards on a darker ground for the members: the platform is square and flat, and a hairline parts
  two views well enough.
- A ring around the focused member: without cards it reads as a selection box; a hairline on
  its top edge says it quietly.
- A header bar on each member (breadcrumb, ⋯, ×): it stacked on the view's own header, two rows
  saying the same thing in different type.
- A placeholder panel in the motion-panels group while dragging, so the views resize for real:
  the panels are keyed by role, so a count change moves views between panels, re-parenting an
  editor or a terminal on every change of slot, and the library animates every size change.
  Transforms on the members open the same gap without laying anything out.
- Nesting motion-panels groups for any number of members: closing a middle one would fold every
  member after it.

## Code

- `apps/desktop/src/renderer/src/state/tab-descriptor.ts`, `shell-workspace.ts`, `shell-tabs.ts`,
  `alt-open.ts`
- `apps/desktop/src/renderer/src/features/shell/`: `app-shell.tsx` (ReUI's `app-shell-21`),
  `tab-strip.tsx`, `tab-switcher.tsx`, `tab-switch.ts`, `split-view.tsx`, `use-tab-drag.ts`,
  `tab-view.tsx`, `tab-look.tsx`, `use-shell-shortcuts.ts`, `new-tab-view.tsx`;
  `hooks/use-session-tabs.ts`
- `apps/desktop/src/renderer/src/components/ui/motion-panels.tsx`
- `apps/desktop/src/main/menu.ts`: ⌘W and ⌘⇧W
- `state/surfaces.ts`: the plugin seam onto the shell's tabs.

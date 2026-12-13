# Home

The vault's library, after Notion's. One centred column: the vault's
name as the page's title, a row of tabs with search and New note at its end, and one plain table.

**Not built.** The library described under How it works (its tabs, table and Activity) has no view in the renderer today: the New tab below is what an empty pane shows ([not-built](../not-built.md)). What a vault opens on is its front page, below.

## How it works

- **Tabs.** Recent (every file, newest change first), Notes (markdown that is not a task), Tasks
  (task files) and Activity. A tab shows at most 50 rows: the library is a glance; the tree and
  the palette are the index.
- **One left edge.** The title (`text-2xl`, the size every page title takes), the first tab's icon,
  the table's header and every row's icon line up; the tabs and the rows hang their fills out past
  that edge. The title sits close over the tabs (`gap-3`), the table further below (`gap-6`).
- **The table** has three columns: the name with its icon, when it last changed, and who changed
  it. Rows are 44px with hairline dividers; a click opens the file, and a right-click offers Open,
  Open in new pane, Pin to sidebar and Copy path. Columns give way on a narrow
  pane (By goes first).
- **Git is the record of who and when** (`notes.fileCards`, `main/vault/file-cards.ts`): the last
  commit that touched each shown file, never the mtime, which a clone or a pull resets. A file
  with no commit yet falls back to its mtime and reads "Not committed".
- **Activity** is the newest commits, one line each (who, what, when, after Linear's issue
  activity), with the files each touched under it, any of which opens. Every save is a commit (a
  teammate's pulled in, the agent's), so this one list shows what the agent wrote or a teammate
  moved without either reporting it (`history.activity`, read when the vault's files change).
- **Search** is a field that opens from the magnifier, matching names; Escape closes it.
- **New note** makes `Untitled.md` (or `Untitled 2.md`…) at the root and opens it.
- Each region says what it is doing: a shimmer while who-and-when loads, an inline error with
  Retry, and an empty tab offers New note (or Clear search when a search found nothing). A failed
  who-and-when lookup costs only the By column: the names and times are already known, so the
  table stays and the error with Retry sits above it. Activity never clamps a commit's subject.

**The New tab** (`features/shell/new-tab-view.tsx`, also an empty pane's) is kept to where you are and what to
start: the vault, the day and its open tasks (the word _tasks_, an inline link in that sentence,
opens the board), the wordmark in the vault's brand colour (the view's one point of colour), and
three cards, New document (⌘N), Today's note (⇧⌘D) and New agent session (⇧⌘N; only while the
agent runs, and it starts one in the default agent as ⌘N does on the Agents side), each showing its
key. The Holis' arcade plays behind the top of it ([tabs and panes](tabs-panes.md), The arcade). It has no recent
documents, README or search: the sidebar and ⌘K have those.

**The front page** is what a vault opens on: a note or any file (a rendered HTML file too), the
daily note, the board, the graph, the apps, a sidebar app (Calendar) or a vault app. Two answers,
`frontPage` in `.holi/settings/app.yaml` (the vault default) and in `app.local.yaml` (yours), and
the two are kept apart rather than merged per key: yours wins, the vault's answers when you have
none or yours no longer opens (its file is gone, its plugin is off), and with neither the vault
opens as before, on its saved workspace or a New tab. A front page is kept as the key the shell
opens ([tabs and panes](tabs-panes.md)), a vault path for a file, and the daily note as `holi:daily`,
which becomes today's note when it opens. A session, Settings or a New tab cannot be one.

- **When it opens.** The first time an app session shows the vault, once its settings and files are
  read: on launch, and on the first switch to another vault. It comes forward where it is already
  open. A file opens as a tab; a sidebar destination comes forward without changing the saved
  workspace. A vault switched back to keeps the workspace and destination it was left with.
  ⌘T and + still open a New tab: a new tab is for starting something, the front page for arriving.
- **Setting it.** A tab's right-click menu and a document's ⋯ menu offer Set as front page, For me
  or As vault default, each checked while it is that answer (unchecking resets it). Settings,
  General, has a row per level with a searchable picker (Default, Daily note, the views and apps,
  then every note and file) and Reset.
- **The Front page button** is the first of the sidebar's bottom buttons
  ([sidebar](sidebar.md)): it brings the front page forward, or opens it; ⌘-click opens a file
  beside what is in front. A sidebar destination stays full-width and never becomes a split
  member. Its tooltip says what the front page is.

There is no folder view: a folder is expanded in the tree, and a folder that is a document (an
app) opens as itself.

## Code

- `apps/desktop/src/renderer/src/features/shell/new-tab-view.tsx`: the New tab.
- `apps/desktop/src/renderer/src/state/front-page.ts`: which front page is in force.
- `apps/desktop/src/renderer/src/features/shell/use-front-page.ts`: opening it, and Set as front page.
- `apps/desktop/src/renderer/src/features/settings/pages/front-page-rows.tsx`: its Settings rows.
- `apps/desktop/src/renderer/src/composites/arcade/`: the arcade behind the New tab.

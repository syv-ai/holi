# File tree

The sidebar explorer shows the vault as the folders and files on disk. It reads as a plain list: each row is a chevron, an icon and a name, indented a step per level. It does what an editor's explorer does: context menu, inline create and rename, multi-select, keyboard navigation, drag to move, cut, copy and paste. Every move keeps `[[links]]` intact, and files dropped in from Finder are copied into the vault.

## How it works

**A projection of the snapshot.** The tree is built from the vault snapshot (a directory walk plus a watcher) and holds no data of its own. A note created by the agent, by a pull or in another window appears without a refetch. Expansion, selection and focus are the component's own state. The rules that do not need the DOM live in `lib/tree-view.ts`: whether a move may happen.

**Folders are real.** A folder row comes from `snapshot.dirs`, which lists every directory holding a file, so a folder whose contents are all filtered out still shows. New Folder writes a `.gitkeep` so the empty folder persists and syncs; a keep-file is a folder signal and never shown as a leaf. A folder still being named exists only in client state.

**The look.** The app's one tree (`components/ui/tree.tsx`, ReUI's `tree`, here driven by headless-tree in `features/sidebar/files-section.tsx`; see [ui-system](../ui-system.md#page-baseline)). Every row is the same size at every level: a folder's chevron, an icon and the name, with a flat indent per level and nothing drawn between levels. The open file is bold. Little moves: a folder opens and closes at once, and a row appearing by itself (a pull, the agent's file) is simply there. A row the tree put somewhere (made, moved, renamed, dropped in, revealed) rises in once (`TreeItem`'s `arrived`, `motion-in-rise`), so the eye finds where it went. It replaced a tree with connector rails, a brand-lit path to the open file, a brand bar sliding between roots and folders sliding open, which was too much motion for the thing you look at most.

- Icons are VS Code's: `FileType` draws Material Icon Theme's icon for each type, the set a vault's developers already know from their editor, and the folders (open or shut) come from the same set. A folder leads with its chevron and its folder icon. A file has no chevron, and its icon sits in the folder icon's column, so a root file lines up with the root folders: its type icon, a note's included (no `.md` in its name), a task's status, or the vault icon map's emoji, which also replaces a folder's icon.
- `expansion` is `single` by default: opening a folder closes the other branches, so one path is open. `multi` lets folders stay open. The open file's branch always opens.
- A `@headless-tree/react` instance turns the tree data and the open set into the flat, indented rows and their `aria` tree semantics. It is fed controlled state and nothing else: the clicks, keys, drag and drop, menus and name fields below are the explorer's own handlers on the rows.

**Opening.** A click opens a preview tab, a double click pins it, and ⌘-click or ⌥-click opens the file in a new pane beside the view in front (see [tabs and panes](tabs-panes.md)); on the file already in front it only selects the row, since a view is open once. A click on a folder opens or closes it.

**Selection.** ⌘⇧-click adds or removes one row, ⇧-click selects the range from the last clicked row, ⇧↑/↓ extends it and ⌘A selects every visible row. The row menu, the keys and a drag act on the whole selection when the row is part of it, and on just that row otherwise. A selection shows a fill only once it holds more than one row: a single one is already shown by the open file's weight and the focus ring. Clicking blank space in the explorer clears the selection and row focus; clicks on rows, menus and name fields keep their own behavior.

**Keyboard.** The tree is one tab stop. ↑/↓, Home and End move it, and the selection with it. → opens a folder and then steps into it; ← closes it and then steps out to the parent. Enter opens a file or toggles a folder. Letters typed in quick succession jump to the next row whose name begins with them. Escape collapses the selection to the focused row. F2, ⌫ and ⌘X/C/V/D do what the menu says. ⌥⌘C and ⌥⇧⌘C copy the focused row's absolute and relative path, VS Code's keys; with focus elsewhere outside text and the sidebar open, they copy the selected row's, as F2 renames it.

**Toolbar.** Beside the Files label sits one row of icon buttons a small gap apart: the bell,
**+**, Search and ⋯. The bell subscribes this person to the vault: Holi records where they are and,
from then on, which changes others make in it (a row's own bell does the same for a folder or a
file; nothing reads the changes back to them yet). It is in the brand colour while on, and its
tooltip says what it does. **+** unfolds into the New menu (New document, New folder, what enabled claims
make, New task, New link and New meeting, and New app). ⋯ holds what is about the tree, not a file: the same New items,
then Show task files, Show hidden files, Collapse all and Mark all as read. What acts on a file is in
its row menu only.

- **Where a new item goes** is next to the focused row (`newItemPlace`): inside a focused folder as
  its first row, right after a focused file or app in its folder, and at the root when nothing is
  focused. The name field appears there as a row at that level. New app in the + and ⋯ menus asks
  for the same folder, and for the vault's root when an app cannot be made there.
- **A new file can start local.** With this person's New files start local on
  ([settings](settings.md)), a new document is `Untitled.local.md` and a file dropped in from
  outside the vault gets `.local.` before its extension (`keptLocalPath`), so it stays on this
  machine, dimmed like any local file, until it is shared from its row menu. Main names both and
  reads the setting itself (`main/vault/new-files.ts`); when this machine's settings file is
  broken ([settings](settings.md), `localFault`) it creates nothing and says why, in one toast
  for a whole drop. A dropped file with no extension cannot carry
  the marker and is refused by name. The agent is asked to name the files it creates the same
  way, by a personal memory Holi keeps while the setting is on
  ([agent memory](agent-memory.md)); nothing enforces it. Folders, and what a claim makes (a task, a link, a meeting), are
  made as ever, the mobile app's new note is shared at once, and a shared note still shows the
  names of the local files it links
  ([ADR 0047](../adr/0047-new-files-start-local.md)).
- **New meeting** starts with Untitled. The meeting plugin checks dated meeting
  folders in the selected folder and adds (2), (3) and so on to the folder and
  transcript heading. App names do not affect the title.
- **A task** is named by its title; the tasks plugin names the file, and it opens pinned, as ⌘⇧T's does, whether
  or not the tree shows task files. **An app** is not made by the tree: New app asks what it should do and starts an agent
  session that builds it in that folder ([vault apps](vault-apps.md)).
- **A row lands in view.** Whatever the tree makes, moves, renames, reorders, drops in or is
  asked to reveal goes through one place (`land` in `files-section.tsx`): once the snapshot
  has the row, its folders open, it is selected and focused, and headless-tree's `scrollTo`
  brings it into view (`block: 'nearest'`, so a visible row does not jump, and clear of the
  fades at the tree's edges). Several rows landing together are all selected; the first shown is
  the one scrolled to. A row the tree does not show (a dotfile while hidden files are off, a
  task file while task files are hidden) is let go once a newer snapshot still lacks it, rather
  than shown whenever it next appears.
- **Reveal in Files**, from outside the tree (an app's card on the Apps page), brings the
  Vault sidebar forward and open and lands the row (`state/reveal-in-files.ts`, a numbered
  request the shell and the tree both hear; the tree keeps the last one it answered, since it
  may mount after the ask).

**Row menu.** Right-click on a row offers (`features/sidebar/file-menu-actions.tsx`): Open in split view (a file or an app, not a folder); Start session with this context, or with these files for a selection the row is part of, while an agent is running ([agent sessions](agent-sessions.md)); Open in Finder (Explorer on Windows, the file manager elsewhere), Copy relative path (⌥⇧⌘C), Copy absolute path (⌥⌘C), and Copy Holi link on a file that is not local; Share with the vault on a file whose own name carries `.local.` (the rename that takes the marker out, `keptInVaultPath`, with links rewritten as any move does; there is no way back, since history keeps a shared file); Rename (F2), Move up, Move down and Move to a folder or the vault root; what a claim adds, each item shown when its `when` holds (Finish this app on an unfinished app); and Delete. A markdown note's row also has Create vault app, the document menu's own ([editor](editor.md)): it and Copy Holi link are one definition with the document menu's (`NOTE_ACTIONS`, `state/document-runs.ts`), with the same enable rule and the agent's mark on the agentic one; Create vault app opens the note, whose pill follows the run. Main resolves the absolute path and does the revealing (`files.absolutePath`, `files.reveal`), inside the vault and in the platform's separators, so no absolute path crosses from the renderer. Below the row's items, and alone on empty space, comes the New menu: New folder, New task, each claim's New item, made where a new item goes (above), and New app while the vault apps plugin runs, except on a row whose folder an app cannot be made in ([vault apps](vault-apps.md)); then Show task files, Show hidden files and Collapse all.

- A move that would share a local file asks first, whatever started it: Share with the vault, a rename that drops `.local.`, a drag or a rename out of a `.local.` folder, a task moved out of one. The confirm (`state/share-confirm.ts`, mounted in the shell) names the files, belongs to the vault it was asked in and answers no when the vault changes. Declined, nothing moves, and the name and the order stay. A taken name is reported before anything is asked. Main's move primitives (`renameNote`, `moveNotes`, which carries the folders too) refuse such a move that was not confirmed, judging by what is on disk (`main/vault/share-guard.ts`).
- Rename, cut-and-paste and drag are one batch move: a single-pass link rewrite over the whole `from → to` map, open tabs retargeted, and a commit before and after. A move that would change nothing, or put a folder inside itself, is refused.
- Copy, paste and Duplicate make new files and leave links pointing at the originals. Duplicate appends ` copy`.
- Create, move and copy refuse to overwrite an existing path.
- A rename, move or copy refuses a file that is a symbolic link or sits under a linked folder, before it changes anything.
- Delete previews inbound links from outside the deleted set; they are left dangling, not cascaded.
- A deleted folder goes with its documents: its `.gitkeep` and the folders left empty go too.
  A file the preview never listed (a `.local.` file) stays, and so does the folder holding it. A
  folder with no documents left goes without a preview.
- The name field opens in place: a rename in the row, and a new folder, or a file a New item made as Untitled, in its own row as soon as the vault has it, selected and scrolled into view, so typing names it. Enter commits; Escape or leaving the field cancels. The field selects the name up to its extension, and up to the first `.local.` on a local file (`nameStemEnd`; nothing at all on a name that starts with the marker), so typing a new name keeps the file local. A note is renamed without its `.md`, which is added back, and New File appends `.md` when no extension is typed.

**Drag and drop.** One mechanism. A row's drag is a native OS drag of the target files, so they can be dropped into other apps. Everything dropped on the tree arrives as files, except a web address dragged from a browser, which a claim that takes one saves (New Link: [links](links.md)); for files the path decides: a source inside this vault is a move through the move path, anything else is copied in. The destination is the folder under the pointer, a file's folder, or the root for empty space. The target folder is tinted while a drag is over it, and a closed folder opens after a short hover. A name clash is refused per file with an exclusive copy, and the skipped names stay listed until dismissed. A cloud placeholder that is not downloaded (`ETIMEDOUT`) is refused by name, and a folder from Finder is refused with a sentence. Dropping a row into Finder does not work, which is why Copy to Folder and Move to Folder exist; both auto-rename at the destination, and a move warns about dangling links and removes only the files whose copy landed.

**Your own order.** The tree sorts folders first, then by name, until you arrange it. A drag onto a
row's top or bottom edge (the tree's drag line, a rule with a ring at its start, shows where) drops beside that row: into its folder if it came from
elsewhere, and at that place in the folder's order, which the tree then keeps
(`lib/tree-order.ts`, `state/tree-order.ts`). The middle of a closed folder still drops into it; an
open folder's lower part does too, since its contents show under it. The order is per vault and
machine-local, like pins: how one person arranges the tree is not a decision about the vault, and a
kept order never conflicts with a teammate's. Placed children come first in their order; anything
never placed (new, or pulled in) follows in name order. A placed path that has gone is ignored rather
than removed, so an undone rename finds its place again.

**Unread.** Explicit subscriptions are off by default. Enabling one captures a
baseline rather than flooding the tree with old changes. The subscribed change query
excludes verified own work; otherwise eligible unknown-source changes remain unread,
without inferring ownership from author strings. Unread file names and their closed
ancestor folders are bold. File, folder and vault mark-read actions use a captured
query receipt, so later arrivals remain unread. Ordinary file viewing acknowledges
only a proved committed revision actually displayed in a visible, unlocked view.
Rendered HTML matches a native-completed document’s served-byte fingerprint; MDX
Preview matches the exact compiled source of its ready native presentation. Hidden
source buffers, iframe load alone and obsolete publications cannot acknowledge
newer changes ([rendered-source receipts](../adr/0021-rendered-html-source-receipts.md)).
Subscriptions and retained seen revisions are machine-local main-process state,
keyed by vault remote; the shell-mounted unread projection follows the active vault.
Cached subscription controls stay usable during background snapshot refreshes; initial
loading, error retries and pending subscription writes remain guarded.

Subscribed history uses bulk local Git traversal rather than a recent-commit window
or endpoint net diff. It retains early edits, reverts, deletions and changes against
every merge parent, deduplicating only identical commit/path pairs. Seen revisions
suppress only their own ancestors, not incomparable sibling edits. Queries share a
five-second, 8 MiB cumulative Git-output budget, with explicit incomplete outcomes
rather than truncated success or a reset baseline. The history warning stays visible
while background retries are pending in the same context; a complete response clears
it, and changing vault, account or subscriptions retires it. Commit and path-pair
counts are not limits. Replacement objects and lazy fetching are disabled; historical
symlink and gitlink records are excluded without reading their content.

**Catch up.** Files → More file actions → Catch up opens a guided tab, also available
in the command menu. Previous file and Next file traverse a captured queue of
subscribed unread paths. Eligible changes are labelled Source unknown, not attributed
to another person. Each visited comparison remains fixed even when a new commit
arrives or its tree marker clears. Review remaining changes starts a fresh queue.
The comparison uses the retained seen commit and the exact displayed commit through
History; without a retained seen revision it shows the confirmed committed snapshot
and explains the missing comparison. Missing or unsupported history remains visibly
unavailable and unread, never a fabricated addition or deletion. Loading and errors
are distinct from an empty queue, with Retry. Hidden, unfocused and agent-locked
views cannot acknowledge new display proof; vault, account and subscription changes
retire outstanding work. Only the matching displayed revision is acknowledged, so
later changes remain unread across restart. See [History](history.md).

**Folder documents.** A claim's `folder` (`{surface, entry, ready?}`) makes a matched directory that holds its entry file one document, and its `decorate` (`{icon, name, suffix}`) names and marks the row; a rename keeps the suffix. Vault apps and meetings both use folder claims. A vault app's bundle (a `<name>.app` folder) is a folder that behaves as a file. It shows as one row with an app glyph and its name without `.app`, sorts with the files, and opens the app with a note's gestures. →, Show App Files, or its chevron expands it so its files can be edited; the chevron sits where a folder's does, shown on hover or focus and while the files are open. ←, Hide App Files or that chevron closes it. A drop on it lands beside it, and New File or Paste on it land beside it too. It moves, renames, copies and deletes as a folder. It needs its `index.html` to be an app; before that, or for a macOS app copied in, it is a folder. Without its `app.yaml` it is dimmed, a click shows its files instead of opening it, and its menu offers Finish this app instead of Open. See [vault apps](vault-apps.md). A plugin's folder document (a community plugin's deck, `<name>.deck`) opens as its surface from a press on its row, and its chevron alone expands it to show the files inside, which open as files; its icon is the presentation one. A folder document's row shows its kind's icon, and its tab shows the same one (`FolderDocumentMark`).

**Reveal.** A command elsewhere (Edit Source on a vault app) can ask the tree to show a path. The tree opens down to it, selects it and scrolls it into view, even while it is hidden. A request made while a name is being typed is dropped.

**Hidden files.** A per-vault toggle in the header shows or hides entries with any dot-prefixed segment (`.holi/…`, `.claude/…`). Machine-local files are not hidden: `.local.` means the file does not sync, not that it is out of sight, so a personal `Home.local.app` shows like any app. Hidden by default and remembered per vault. It only filters the view; a revealed path shows even while hidden. `AGENTS.md`, `CLAUDE.md` and `MEMORY.md` are never hidden.

**Local and ignored files.** Machine-local files reach the snapshot and show in the tree, dimmed because git ignores them, but never sync. Local markdown is listed as a file, outside the note link graph. The watcher ignores them, so they refresh on the 30 s heal, except the personal theme, the personal settings and a personal app, which reload live. Anything git ignores is dimmed, from `git check-ignore` carried on the snapshot. That is the one answer: every vault's `.gitignore` carries the local-only lines, so `.local.` paths (folders included) and secret files are among them, and one someone committed anyway, which does sync, is not dimmed. The dim is on the row's contents, not the row, so a selection behind it stays solid. A file autosave holds back for its size ([vaults and sync](vaults-sync.md)) carries a warning right after its name (a long name truncates before it), and so does each folder above it while closed; the tooltip names the reason against the limit main held it back at (`Not synced: 11.7 MB, over the 10 MB limit`, sizes written as Settings writes the limit), and the row menu leads with Commit anyway and Keep local. `.git`, `node_modules`, temp write files and OS junk (`.DS_Store`, `Thumbs.db`) are never content, and the seeded `.gitignore` keeps the junk out of a commit.

**Claimed files.** A claim may hide its files until shown (`hideable`): task files are hidden by default behind Show task files, a per-vault toggle on this machine, because the board owns them. The tree lists claimed files from `snapshot.claimed`, a file that would not parse included; a claim that does not hide its files shows them always. A plugin marks paths (`pathMarks`): a task leaf carries its status glyph and a done task is struck through. Today's daily note is marked `today`, with the tasks plugin's count of open tasks linking to it, in brand text at the row's right end.

**Icons.** A file's type glyph is coloured by extension; git's own files show the Git mark. Any row (note, folder, binary) can instead carry one emoji from the vault's icon map: `.holi/settings/icons.yaml`, committed, under a per-key `.holi/settings/icons.local.yaml`. Set it with Edit Icon; an empty field removes the entry. Keys are normalized vault paths, written back sorted; a key outside the vault is dropped. The value must be exactly one emoji (either variation-selector spelling, or a lone pictograph) and anything else is ignored. The note's tab shows the same icon. The Icons settings section lists every entry and marks those whose path is gone.

**Not built:** the icon map is not applied in the fresh sidebar (no Edit Icon, no emoji on a row or a tab) and folders take no colour; the Icons paragraph above and the Colours paragraph below describe the design ([not-built](../not-built.md)).

**Colours and counts.** A folder can be given a colour from its row menu (Colour, eight categorical hues and No colour). Its glyph takes the hue with a light fill of it, so a person finds their folders at a glance, as a knowledge base's coloured folders do. Colours are per vault and machine-local (local storage, keyed by remote), as pins are: how one person marks their folders is not a decision about the vault. A colour names a path, so a renamed folder loses it until it is coloured again, and an undone rename brings it back. An emoji from the icon map still wins over the glyph. Every folder also shows, at its row's end, how many files it holds at any depth, of those the tree shows.

Path identity and filesystem access follow [canonical path authority](../adr/0017-canonical-path-authority.md).

## Rules

- The tree is a view of the snapshot. It never caches vault data.
- Every tree write keeps the flush, commit, operation, commit order.
- Local-ness is the `.local.` marker and nothing else. Git keeps local files out of commits.
- The icon map is the only place icons live, and an entry left behind by a move degrades to no icon.
- Links inside fenced code are rewritten on a move like any other link, so a move in Holi and one in a terminal produce the same files.
- A rule that does not need the DOM goes in `lib/tree-view.ts`, with a test.

## Rejected

- Letting headless-tree run the tree (as an earlier version did): it captured handlers once, so every action read state through refs; its click handling had to be overridden for the modifier clicks; and its drop and focus handling needed workarounds to stop a refused drop opening a window and a first drop throwing. It is back only to flatten and indent for ReUI's component, with its state controlled and none of its selection, hotkey or drag-and-drop features; the rules stay in `lib/tree-view.ts`.
- Connector rails, a brand-lit path, a sliding root bar and a disclose slide: each was a motion or a line to read past on the surface looked at most. The tree is calm now and is the ReUI component the rest of the app's design system already uses.
- Two drag mechanisms (native for files, the web drag for folders): two drop paths for one move.
- ⌘-click as the selection toggle: ⌘-click already opens a file in a new pane, as it does on a link in the editor.
- An icon in the note's frontmatter: it cannot serve folders, binaries, agent instructions or local markdown, and two sources need a precedence rule.
- An emoji in the filename: a wiki-link would need the icon to be written.
- Folder colours in the committed icon map: a colour is how one person finds their own folders, and a committed one would repaint everyone's tree.
- Fixed hidden roots for `AGENTS.md` and friends: the agent's instructions should always be visible.
- OS-trash delete: git history is the recovery path, and the link preview is the safeguard.
- Waiting for a cloud file to download on drop: the fix belongs in Finder.

## Code

- `apps/desktop/src/renderer/src/features/sidebar/files-section.tsx`: the tree, its
  state, keys, row menu and drops
- `apps/desktop/src/renderer/src/components/ui/tree.tsx`: the tree's look (ReUI `tree`), shared with the settings rail and History
- `apps/desktop/src/renderer/src/lib/tree-view.ts`: move validity
- `apps/desktop/src/renderer/src/lib/tree-data.ts`, `tree-actions.ts`, `tree-order.ts`, `tree-paths.ts` and `state/tree-order.ts`: snapshot to tree data, clipboard, delete preview, planned moves, your own order
- `apps/desktop/src/renderer/src/state/reveal-in-files.ts`: asking the tree to show a path
- `packages/shared/src/unread.ts`, `apps/desktop/src/main/vault/unread.ts` and
  `apps/desktop/src/renderer/src/state/unread.ts`: the unread rules, the pull's commits and the
  kept set, and the renderer's copy of it
- `packages/shared/src/path-safety.ts`: `isHiddenPath`, `isLocalOnlyPath`, `keptLocalPath`, `keptInVaultPath`, `isKeepFile`
- `packages/shared/src/icon-map.ts`: icon map parsing and validation
- `apps/desktop/src/main/vault/vault-store.ts`, `vault-files.ts`, `git-ignored.ts`: scan, non-content rules, ignored paths
- `apps/desktop/src/main/vault/move.ts`, `copy.ts`, `import-files.ts`, `export-files.ts`: move with link rewrite, copy, import, copy and move out

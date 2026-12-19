# Keyboard shortcuts

The fresh shell's keys live in one table, and the Keyboard shortcuts dialog is drawn from that
same table, so the sheet can only show keys that work. The dialog opens from the profile menu's
**Keyboard shortcuts** item, from `?` outside a text field, and from ⌘/ anywhere. It doubles as a
command list: `?`, ↓ to a row, ↩ runs it, so a person who forgot a key can still use it.

## How it works

Pasting a `holi://` link while focus is on the page opens it. Paste into an editor, field or terminal remains ordinary paste; this is a paste event, not a keyboard shortcut or a row in the table.

- **The table** (`lib/shortcuts.ts`): each row is an id, its keys as glyph strings
  (`lib/hotkey.ts`), the label and group the dialog shows, and when it may fire. It holds no
  handlers: the shell's state is React state in the app shell, so the component that owns a piece
  of state registers a handler for the id while it is mounted (`useShortcutHandlers`,
  `state/shortcuts.ts`). The app shell registers navigation, tabs, apps and help; the file tree
  registers rename and collapse all.
- **Live rows.** The ids with a handler are an atom. A key fires only a live row, and the dialog
  lists only live rows: Mail and Calendar appear once their account is connected, Agent sessions
  once the agent plugin runs, rename only while the sidebar is open to show the field. Sidebar apps may
  declare a shortcut; malformed declarations and conflicts with any built-in binding or an earlier
  accepted plugin declaration are ignored. Plugin rows use `plugin.sidebar.<app-id>` ids, distinct
  from core rows, and the first contribution for a destination id wins. Conflict checks use the
  dispatcher's platform and physical-key matching, including symbol Shift tolerance and Alt key
  fallback. Shipped native menu accelerators are reserved even when they have no renderer handler;
  this includes the platform's redo, reload, and full-screen bindings.
  The accepted shortcut appears in the dialog and its sidebar tooltip only while its contribution
  is running.
- **One dispatcher, two phases.** The app shell installs `keydown` listeners on the window that
  resolve a key against the table with a pure function (`resolveShortcut`), so a test says exactly
  when a key does and does not fire. The bubbling one runs most rows, so the focused widget goes
  first. The capturing one runs only the rows marked `capture`, before the focused widget sees the
  key, and keeps the key from it. ⌃Tab and ⌃⇧Tab are captured for switching tabs, and the split
  focus chords are captured so editors and terminals cannot consume them first. Split-only rows
  remain guarded by their live handlers. A handler is told the key event that ran it,
  so it knows a key from the dialog. The application menu's `menu:command` channel runs ids the
  same way. A plugin whose widget would otherwise keep a key from the bubbling listener hands it to
  Holi first through `claimShortcutKeyAtom` (`@/plugin-api`): a key that matches a live bubbling
  row is Holi's and never reaches the widget, even when the row declines it (a held key, an IME
  composition, an open dialog). Inside a PDF this puts Holi before the viewer, so ⌘1 goes to tab 1
  rather than the viewer's fit-width.
- **Embedded split focus.** Browser WebContents and sandboxed HTML frames use native
  input interception because their keys do not bubble into the shell. The authenticated
  UI report supplies revision-bound admission from the same live shortcut table. Only
  the exact current split chord is consumed, never composing input or a chord behind a
  modal. Native source ownership is rechecked through delivery; the renderer verifies
  the visible source pane and focuses that member before stepping the split. HTML
  source correlation does not wait for a successful read receipt. See
  [ADR 0034](../adr/0034-native-split-focus-admission.md).
- **Platform keys.** On a Mac ⌘ is Command and ⌃ is Control, each only itself; elsewhere both are
  Ctrl, and the dialog says `Ctrl`, `Alt`, `Shift`. A Mac never takes Control's text-editing keys
  (⌃B, ⌃K, ⌃N) for a ⌘ shortcut. A symbol key such as `?` ignores the Shift that types it.
- **The dialog** is a shadcn `Dialog` holding the installed `Command` (cmdk) list: one column of
  groups under their headings, each row a `listbox` option whose accessible name is its label and
  its keys (`New tab, ⌘ T`), the keys drawn as `Kbd` chords. The search field is focused on open
  and filters by label, group or key name with the dialog's own substring match
  (`shortcutSections`, cmdk's fuzzy filter off); typing selects the first match. It has no motion
  of its own beyond the Dialog's: it opens many times a day.
- **Running a row.** ↑ ↓ move, Home and End jump, ↩ (or a click) runs the selected row, and the
  first row that runs is selected on open. A row runs through `runShortcutAtom`
  (`state/shortcuts.ts`), which calls the same newest registered handler the `keydown` listener
  and the menu's channel call, so a row can only do what its key does. ⌘W's row runs `tab.close` as the menu's
  accelerator does. Choosing a row closes the dialog first; once it has closed, focus goes back to
  where it was when the dialog opened and only then does the action run, so what the action
  focuses (a new tab, the terminal) keeps it. A plain close hands focus back the same way, since
  the dialog has no trigger for Radix to return to.
- **Rows it only shows** are options marked `aria-disabled`, dimmed and skipped by the arrows: a
  gesture (Split view's drags, ⌥-click), Go to tab ⌘1–9 (one line for nine keys cannot say which
  tab), and Show keyboard shortcuts, the dialog itself. Those carry `listOnly` in the table;
  `runsFromList` says which rows run, and a test pins that every one of them has a handler
  registered somewhere in the renderer. Keys that need focus in a particular place (the editor's
  bold, a list's arrows) are not in the table at all. ⌘R refreshes the focused document from disk
  without remounting its view; pending edits merge with incoming text under the editor's normal
  conflict-preserving save rules.

## Bindings

| Group      | Action                        | Mac                   | Windows / Linux           |
| ---------- | ----------------------------- | --------------------- | ------------------------- |
| Navigation | Search                        | ⌘K                    | Ctrl K                    |
| Navigation | Toggle sidebar                | ⌘B                    | Ctrl B                    |
| Navigation | Show vault                    | ⇧⌘E                   | Ctrl Shift E              |
| Navigation | Agent sessions                | ⌘J                    | Ctrl J                    |
| Navigation | Open board                    | ⇧⌘B                   | Ctrl Shift B              |
| Navigation | Open front page               | ⇧⌘F                   | Ctrl Shift F              |
| Navigation | Open apps                     | ⇧⌘A                   | Ctrl Shift A              |
| Tabs       | Next tab / previous tab       | ⌃Tab / ⌃⇧Tab          | Ctrl Tab / Ctrl Shift Tab |
| Tabs       | Go to tab 1 to 8, or the last | ⌘1 to ⌘9              | Ctrl 1 to Ctrl 9          |
| Tabs       | Close tab                     | ⌘W (menu)             | Ctrl W (menu)             |
| Tabs       | New tab                       | ⌘T                    | Ctrl T                    |
| Tabs       | Close all tabs                | ⌥⌘W                   | Ctrl Alt W                |
| Tabs       | Reopen closed tab             | ⇧⌘T                   | Ctrl Shift T              |
| Split view | Split view                    | ⌘\                    | Ctrl \                    |
| Split view | Separate split view           | ⇧⌘\                   | Ctrl Shift \              |
| Split view | Focus next / previous view    | ⌥→ / ⌥←; Vim: ⌥L / ⌥H | Alt → / ←; Vim: Alt L / H |
| Panel      | Toggle terminal               | ⌃\`                   | Ctrl \`                   |
| Panel      | Show output                   | ⇧⌘U                   | Ctrl Shift U              |
| Files      | New document                  | ⌘N                    | Ctrl N                    |
| Files      | Refresh document              | ⌘R                    | Ctrl R                    |
| Files      | Open today’s note             | ⇧⌘D                   | Ctrl Shift D              |
| Files      | Rename selected file          | F2                    | F2                        |
| Files      | Collapse all folders          | ⌥⌘←                   | Ctrl Alt ←                |
| Files      | Copy absolute path            | ⌥⌘C                   | Ctrl Alt C                |
| Files      | Copy relative path            | ⌥⇧⌘C                  | Ctrl Alt Shift C          |
| Apps       | Mail / Calendar / Meetings    | ⇧⌘M / ⇧⌘C / ⇧⌘Y       | Ctrl Shift M / C / Y      |
| Help       | Show keyboard shortcuts       | ? or ⌘/               | ? or Ctrl /               |

The document editor's own keys are not in the table: they need focus in a document and are the
editor's to handle ([editor](editor.md)). ⌘F (Ctrl F) finds in the focused document, ⌘G / ⇧⌘G
(Ctrl G / Ctrl Shift G) step through its matches while the find bar is open, ⌘D (Ctrl D) selects
the word or adds its next occurrence, and ⇧⌥↓ (Shift Alt ↓) duplicates the block. None of them
clashes with the table or the menu: the menu's Edit role has no Find, and ⌃⌘F is View's full
screen.

## Rules

- **Never while typing, unless the row says so.** In a text field, the editor or the terminal only
  rows marked `whileTyping` fire, which is every modified key except collapse all and the two path
  copies; `?` and F2 are characters or the field's own there. In the terminal no Control key fires:
  those are the terminal's (Claude Code's own keys included), and on a Mac ⌘ is free because xterm
  leaves Command alone. The exceptions are ⌃Tab (the tab switcher, below) and ⌃\`, which toggles
  the bottom panel ([status bar](status-bar.md)) and is marked `inTerminal`, so the panel closes
  from inside the shell it shows; the panel's xterm hands it back rather than typing it. The panel keys are VS
  Code's, registered by the panel itself, and clash with nothing in the menu or the table (⌘\` is
  macOS's window cycling, so the toggle is on Control).
- **The focused widget wins.** A key it handled (`defaultPrevented`) is not a shortcut, which is how
  the editor's ⌘B stays bold. shadcn's sidebar had its own ⌘B listener; it is removed, or the
  sidebar would toggle twice.
- **⌘B in an app only opens the sidebar.** With Mail or Calendar in front, ⌘B shows or hides the
  files sidebar as it does anywhere, and the app stays in front, so there is nothing to confirm.
- **⌘N is the side's own new.** On the Vault side it creates a document; on the Agents side it
  starts a session in the default agent (the mode's `newSession`). One binding, so the two never
  fire together.
- **Behind a dialog** only the dialog toggles fire (⌘K, ⌘/, `?`): ⌘N must not make a document
  behind a modal.
- **⌘W is the menu's.** It is the File menu's accelerator (`main/menu.ts`), which fires before the
  page sees the key, so its row is display only (`boundBy: 'menu'`) and main sends `tab.close`.
  From a sidebar destination, ⌘W returns to the saved workspace without closing its tabs.
  Settings remains a regular tab.
- **⌃Tab is a hold.** With ⌃ held, each Tab steps the tab switcher (⇧Tab back) and letting go
  of ⌃ opens the tab selected; Escape cancels ([tabs and split view](tabs-panes.md)). It fires in
  the terminal too (`inTerminal`) and before it (`capture`), so the agent never gets the Tab or the
  Escape. The list is most recently used first, so a quick ⌃Tab goes back to the tab you were
  just in. Run from the dialog it goes there at once.
- **The tab keys act on the one strip** ([tabs and split view](tabs-panes.md)): the switcher
  and ⌘1–9 go over its entries (the switcher most recently used first, ⌘1–9 in strip order), a split counting as one; ⌥⌘W closes them all. **⌘W closes the
  view in front:** the focused member inside a split (a 2-split turns back into a tab), the tab
  otherwise. A sidebar destination returns to the saved workspace instead. ⌘T opens a New tab
  at the strip's end, or while the sidebar is on Agents starts a
  session in the default agent, as + does.
- **⌥-click opens beside.** ⌥-click (or ⌥↩) a document, a session, a search result or a link and
  it opens in split view beside what is in front, up to four views; the dialog lists it as a
  gesture under Split view.
- **Split view keys.** Sidebar destinations do not become split members, and split actions do not
  change the hidden workspace while a destination is in front. ⌘\ makes a split of the active
  tab and a New tab (or adds a New tab to a
  split with room). ⇧⌘\ separates the active split and ⌥→ / ⌥← (⌥L / ⌥H in Vim mode) step its focused member; the
  three are live, and listed, only while a split is active. Shift turns `\` into `|` on most
  layouts, so the separate row lists both characters, and a key whose spec names the Shift held
  wins over a symbol key that would ignore it (`resolveShortcut`), so ⇧⌘\ never splits. The
  members use two-key Alt chords; the dialog's Split view group lists the bindings for the current Vim mode.
  The drags (to a view's edge, onto a view, a header to the tabs) as gesture rows: a row with no
  keys and a `gesture`, listed while the row it names in `liveWith` is.
- **⌘T is the shell's.** The File menu binds ⌘W and ⌘⇧W; ⌘T is `tab.new`.
- **No clashes** with the menu's accelerators (Edit's ⌘Z ⌘X ⌘C ⌘V ⌘A, View's ⌘R ⌘0 ⌘+ ⌘-
  ⌥⌘I ⌃⌘F, Window's ⌘M, ⌘⇧W, ⌘H, ⌘Q) or macOS's own (⌘Tab, ⌘Space, ⌘\`). A test pins ids and
  keys unique.
- **It is the only table.** Nothing else binds an app-level key; the onboarding threshold's few
  key hints are rows of it too (`firstKey`), so a hint names a key that is bound.

## Rejected

- Binding the shortcuts as menu accelerators: one on ⌘K would take the key from CodeMirror's link
  command, and every accelerator fires in the terminal.
- ⌘⇧] / ⌘⇧[ for tab stepping: on a Mac the key with Shift is `}`, so it needs a physical-key match
  for one pair; ⌃Tab is the convention every platform shares.
- Rebindable keys.

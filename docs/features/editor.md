# Editor

Every note is a `.md` file, edited in ReUI's rich-text editor (Tiptap) on the documents tab. The editor writes the file directly, autosaves, and survives the file changing underneath it. CodeMirror 6 edits the other text files and the Google plugin's mail composer.

## The documents tab

A `.md` file opens in ReUI's rich-text editor (`rich-text-editor-2`, Tiptap) rather than CodeMirror: `features/documents/`, the editor itself in `features/documents/rich-text/`. The file is still the source of truth.

- **Markdown in, markdown out.** Only the body passes through the editor. The frontmatter block is kept byte for byte beside it and put back on save (`markdown.ts`); it is drawn and edited above the text, never in it ([frontmatter](frontmatter.md)). The body round-trips through `@tiptap/markdown` and each extension's own rules, plus three the block lacks (`document-extensions.ts`): `[[wiki links]]` as chips written back as typed (otherwise the serializer escapes the brackets), made a chip too as a typed link's `]]` lands or when one is pasted (`wiki-link.ts`'s input and paste rules), since text left as `[[…]]` would be saved escaped, images whose path stays as written and loads through `holi-vault://`, and raw HTML blocks kept verbatim. Eligible standalone HTML blocks (including inline CSS and SVG) can be previewed as static, sanitized islands; Source edits the original HTML in the document buffer. Fenced HTML remains code, while reference definitions, malformed figure envelopes, conflict-structured content and the agent marker remain opaque/source-only. The preview has no scripts, external resources or navigation; see [decision 0034](../adr/0034-static-html-blocks.md). Text alignment is left out: markdown cannot say it. A file's formatting is normalised the first time it is edited here (a table's divider row padded to its columns), never on open alone. Two patches correct Tiptap's list handling until its releases do (`patches/@tiptap__extension-list@3.32.0.patch`, `patches/@tiptap__core@3.32.0.patch`). Its ordered list read an item's loose text as blocks and wrapped the result in a paragraph, which put a paragraph inside a paragraph once Holi reads such text as one (not fixed upstream). Its ordered-list tokenizer strips one column too few from an item's indented lines, so a continuation line or a third paragraph kept a leading space that each save indented again (fixed by [tiptap#8405](https://github.com/ueberdosis/tiptap/pull/8405), merged but in no release yet: that line of the extension-list patch goes when a release has it). Its list item serializer wrote a paragraph's continuation lines at the margin instead of under the item's text (not changed upstream; the core patch and the rest of the extension-list patch carry it).
- **Saving and outside changes.** Typing saves after a pause. Incoming changes merge with pending local note edits; unresolved overlaps remain in the same note with conflict markers.
- **A file that is a symbolic link.** A link that leads to a file in the vault, directly or by way of other links or a linked folder, opens as that file. Saving writes to the file it leads to, and the link stays a link. A link that leads out of the vault, to nothing, to a folder, or to a place that is never shared (`.git`, `node_modules`, `.holi/state`, a local or secret file) is not opened or saved to, and the tab says why. An open note that becomes such a link keeps its text in the editor, with the reason where a failed save is shown. The scratchpad may not be a link at all. Main decides this for notes, code files, pictures and PDFs alike (`main/vault/document-files.ts`, [ADR 0092](../adr/0092-a-document-opens-through-a-link-that-stays-in-the-vault.md)). The file tree does not list links, a picture that is a link is not drawn inside a note, and restoring an old version of a linked file is refused.
- **Keys.** "/" opens the block menu in insert mode; in Vim normal mode it opens
  document search, whose incremental match is confirmed with Enter. `n` and `N` step
  through the matches in either direction, wrapping, and `p` keeps its paste meaning. Vim's
  line commands (`j`, `k`, `dd`, `cc`, `yy`, `o`, `V` and counts) work on the file's lines.
  Each source line of a paragraph is its own line, and so is each line after a hard break or
  in a code block; `dj` on the last line or `dk` on the first does nothing. Every command
  that acts on a range of lines (`dd`, `cc`, `yy`, `d`, `c` or `y` with `j` or `k`, and `d`,
  `c`, `y`, `x` and `p` in visual line mode) takes the same lines and gives the same answer
  (`rich-text-vim-lines.ts`); `x` in visual mode is `d`. A range that starts or ends partway
  through a block is cut at the line break there, so `dj` or `Vjd` across two paragraphs
  takes only the lines it covers, and blocks it covers whole go with it. In a list a range
  takes only the lines it covers, and an item goes whole when all its lines are covered. A
  parent item's line stands for its subtree: a range that ends on that line, when the rest of
  the item is nested lists, covers the item with all its nested items, so `dd`, `Vd` and `yy`
  on a parent take it with its subtree and `Vp` on it replaces the item and its subtree. A
  range that goes on from a parent line into only some of its nested lines is refused by `d`,
  `x` and `p` ("does not fit in this list" or "does not fit at this position"), and nothing
  changes; `c` there empties the parent line and the nested lines it covers, unless one of
  those is itself a parent line whose nested items the range does not all cover, which `c`
  refuses too. A range may
  cross list items but not table cells. When what is left of the last block would join the first, the
  two must be the same kind of block (type, heading level and code language) in the same
  place: two headings of
  different levels, code blocks in different languages, or a paragraph followed by a quote
  are refused, while a quote's paragraph takes the lines of a plain paragraph after it, as
  Markdown's lazy continuation does, and the cut items of one list join into the first.
  `c` leaves one empty line, so a first block it covers whole stays as an empty block of
  its kind. A yank never joins anything and is refused only where its range crosses a table
  cell. A list put next to a list of the same kind joins it, as Markdown reads the two, by
  `p` and visual `p` alike, and a counted put of a list is one list. A yanked item or a
  yanked whole list put by `p` or `P` on a list item's line goes into that item's list as
  siblings, before it or after it and its nested items, as items of that list (a bullet
  item put in a numbered list is numbered); a plain item and a task item do not mix, so that
  put is refused. A yanked whole quote put by `p` or `P` on a line that sits directly
  in a quote puts what the quote holds at that line's depth, so a quote never lands inside
  a copy of itself; on a list item's line, in a quote or not, it puts each of the quote's
  lines as a paragraph in that item; anywhere else it puts the quote. A visual `p` of it
  takes its lines where the range starts or ends partway through a block, and puts it at
  the depth of the lines it covers when they all sit in one quote. A
  visual `p` puts the register's lines where the covered lines were: after the kept lines of
  the first block, else before
  those of the last block, else in the first block; a register block that would join a
  block of another kind is refused. `o` in a wrapped paragraph and a `p` of yanked lines add a
  source line, or a hard break in a paragraph that already uses them or in a table cell; a
  `p` of yanked lines on a heading adds a paragraph after it, since a Markdown heading
  holds one line, and on a task item's line it makes each of that item's lines a paragraph
  and adds the yanked lines as paragraphs among them, since a saved task item keeps no
  second source line. ⌘B
  is always the editor's, bold where bold applies, so it never reaches the shell's
  sidebar toggle. ⌘K opens the link field in the format bubble. ⇧⌥↓ duplicates the
  caret's block (VS Code's copy line down; the block menu's Duplicate says so), since ⌘D
  selects occurrences.
- **Held keys in Vim mode (macOS).** With Vim mode on, a held key repeats and the accent
  popup is off everywhere in Holi, including while typing in insert mode, in terminals and
  in browser pages. Only a packaged Holi does this. Turning Vim mode
  on or off changes this at Holi's next launch ([decision 0040](../adr/0040-vim-mode-turns-off-press-and-hold.md)).
- **Find (⌘F, Ctrl+F elsewhere).** ⌘F anywhere in a document's view, the text or its header, opens that view's own find bar at the top right of the page, so each view of a split has its own; the shell's table has no ⌘F and the menu binds none. The engine is `prosemirror-search` (`document-find.ts`), the sibling of CodeMirror's search: it holds the query and paints every match on document positions, so a match in a link, a mark or a list item maps exactly. The bar (`document-find-bar.tsx`) is a small Card of installed parts: the query field (seeded from the selection when it is one line) with the count ("3 of 12", "No results") and the Match case, Whole word and Regular expression toggles inside it, then previous, next and close. Typing selects the first match from where the caret was and scrolls to it; Enter or ⌘G steps forward, ⇧Enter or ⇧⌘G back (also from the text while the bar is open), wrapping. Escape, in the bar or the text, closes it and gives the editor focus with the match selected; ⌘F in the bar selects its field. The arrow at its start opens Replace, with Replace (Enter) and Replace all (⌘Enter); a locked page has no replace. Every match is tinted `--find-match`, the selected one `--find-match-current`, both mixed from `--warning` in `index.css`.
- **Next occurrence (⌘D, Ctrl+D elsewhere).** With a caret ⌘D selects the word under it; with a selection each press adds the next occurrence of its text, wrapping, as VS Code does. A word picked from a caret matches whole words only; a selection you made matches anywhere, case-sensitively. ProseMirror has one selection, so the newest occurrence is the editor's own (scrolled to) and the earlier ones are ranges `multi-cursor.ts` keeps and draws (the blurred selection's tint, a 1px caret). Typing, Backspace, Delete, ← → and a one-line paste edit every one at once, as one undo step; a caret at its block's edge does not join blocks. Anything else, Enter, Tab, ↑ ↓, a click, a composition, lets the others go and acts on the newest alone, so a block key never acts on a place it cannot see; Escape collapses to it. The format bubble stays away while there are several, since its marks would reach only one; Space types a space at each rather than asking the agent.
- **The agent.** Space on an empty top-level line (or "/" Ask AI) opens a prompt there; sending it writes a `<!-- holi:agent -->` line where it was asked, saves, and starts a run on this machine's agent (`document-agent.ts`): on Claude Code a background session on Sonnet 5.5 through the agent plugin's `agent.launch`, allowed to read and edit that one file and nothing else; on Codex a job through `agent.job` fenced to that file, which is copied into its scratch folder and back ([agent sessions](agent-sessions.md), Jobs); on Pi a run through `agent.launch` with the person's own permissions, the one file named but not enforced. The format bubble's Ask AI rewrites a selection the same way (improve, fix spelling and grammar, simplify, shorten, or the person's own instruction, typed in a prompt that keeps the passage selected when it opened and changes nothing if closed); its **Start chat**, under those rewrites, instead starts a new session of the machine's default agent beside the document, in split view, with the passage and the document's path in its input as context, unsent, for the person to ask about (the agent's slot `start`, as an app card's Ask about this app does). While a write or a rewrite runs the page is locked: the editor is read-only and nothing in the view can be pressed. A pill at its foot says what the run is doing, read off the session's state (starting, writing, waiting for you in Agents, done), with Stop. A run that ends without removing its marker has it removed.
- **The header.** One line on the page's own ground with a hairline under it, centred where the sidebar's vault row is so the two share a baseline across the split. It starts with a breadcrumb (`composites/vault-breadcrumb.tsx`): each folder above the file (never the vault itself, which every path is in), which reveals its row in the file tree, and the document's name as the title; past two folders the middle ones fold into a menu, and a narrow pane keeps only the title. Then who has written the file (GitHub's commit authors with avatars, the local log's names when GitHub cannot answer: `github.fileContributors`), and one cluster of icon buttons, each named by its tooltip: the save state (`composites/save-status.tsx`, a keyboard-focusable icon in a fixed box so Saving never moves anything; a failed write turns it destructive and raises a toast), History, the robot **Start document session** button ([agent sessions](agent-sessions.md)), the comments toggle, and for a task the properties toggle (Properties in a sidebar); undo and redo with their shortcuts; and a menu with no group labels: Full width and Small text; Copy Holi link and Copy as, a submenu of Markdown (the whole file) and HTML, each item saying Copied in place; Create vault app, which has this machine's agent (Claude Code, Codex or Pi, the `agentProvider` default, never another) make `<name>.app` beside the document (`<name> 2.app` and on when that is taken), a vault app, without changing the document. A note's row menu in the file tree has Copy Holi link and Create vault app too, from the same definition and enable rule (`state/document-runs.ts`): offered once this machine's agent setting is read, with an agent running, for a markdown note whose app would be the vault's shared content (`isAppWritablePath`), and not while a run on it is live. It runs as a session the person can open, watch and add to (`agent.scoped`, [agent sessions](agent-sessions.md), Fenced sessions): on Claude Code a background Sonnet session allowed only the note and the app folder, on Codex its TUI fenced to a scratch folder, on Pi its TUI in a scratch folder with nothing sandboxing it. Stop while it is still starting stops the session the start comes back with, so a stopped run never goes on to write its app. Its pill offers Open session while it runs, and says it waits for you when the session is idle without the app. It is done once the app's `app.yaml` is in the vault, whatever the session does after, and then opens if the document is still the tab in front and was not left while it ran; otherwise its pill offers Open. A session that ends without the app, or would not start, fails, and the pill says why. A link to a heading is copied from the heading itself: the block menu beside a hovered top-level heading has Copy link to heading (`rich-text-block-menu.tsx`).
- **Properties.** A task document shows its fields as labelled properties (`features/planning/task-properties.tsx`, the fields and pickers in `task-fields.tsx`, the same ones New task draws as chips): Status, Assignees, Priority, Start date, Due date, Labels, Project, Estimate and Sharing, each a muted name with its mark and the value beside it, an unset one reading Empty. Where they sit is the person's `propertiesLayout` ([settings](settings.md)): `inline`, a collapsible Properties section above the text in two columns of rows that tint under the pointer, paired across (Status and Priority, Assignees and Labels, Start and Due date, Project and Estimate, then Sharing) and dropping to one column in a narrow pane (the fold is the open document's, not a setting); or `sidebar`, stacked label over value in a panel on the sidebar ground beside the text, where the comments panel sits, both with no line. The sidebar needs room: in a view narrower than 56rem (80rem with the comments open) the properties show inline whatever the setting says. A long value ends in an ellipsis. The header's toggle writes the setting, and waits for the settings to be read. A plain note's frontmatter is not drawn ([frontmatter](frontmatter.md)).
- **Tables.** `/table` makes a table with a header row. Its look is the person's `tableStyle`, set as `data-table-style` on the editor root and defined once in `RICH_TEXT_TABLE_PROSE` (`rich-text-table.tsx`): `banded`, no lines, the header row on `--muted` and the body rows in two quieter fills of it, the block's corner cells rounded, so it never reads as a code block; or `lines`, no fills, a muted smaller header over a `--border` line, `--divider` lines between rows, no vertical lines and the first column on the text's edge. Cell selection, the column resize handle and the table bar work in both.
- **The page.** A press anywhere below the text starts a new line there; beside the text it places the caret on the nearest line.

## Links between documents

An ordinary Markdown link such as `[Related note](../materials/note.md#next-steps)`
opens an existing vault Markdown file relative to the source document. An
unmodified primary click opens the target inside Holi; a heading fragment uses
the existing heading navigation, and `#next-steps` targets the current document.
Encoded filenames and headings work, including local and plugin-claimed Markdown
files. Missing targets, malformed escapes, external URL schemes and modified
clicks are left to the existing link behavior rather than vault navigation.

This is navigation only: ordinary Markdown links are not tracked as backreferences
or rewritten on rename or move. Use [wiki-links](wiki-links.md) for those features;
[Holi links](holi-links.md) open the app from outside.

## How it works

**Two CodeMirror stacks** (`editor/extensions.ts`). `plainTextExtensions` opens a text file that is not a note (`.json`, `.csv`, `.env`) with highlighting and a validity check for known formats, no markdown layers. `plainMarkdownExtensions` is markdown editing with no vault layer, for text that leaves the vault (the mail composer, through the plugin api): GFM tables and fence highlighting, but no wiki-link chips and no `@` completion, which would paste vault paths into an email.

**Files that are not notes.** A file that is not a note opens in the file viewer (`features/files/file-view.tsx`): a plugin's claimed view first (a PDF in the viewer, [pdf.md](pdf.md)), an image in its own tab, other known binaries in a typed placeholder, and any other text (css, yaml, json, `.vue`, `.gitignore`, `.env`) as code, editable on arrival like a note: the plain editor dressed as ReUI's code block (`code-look.ts`: the block's own Shiki highlighter and GitHub themes, so Vue and Svelte colour too, its 13px mono on 24px lines, the numbers muted in its gutter, no soft wrap), autosaved shortly after the last keystroke and held while json or yaml does not parse. ⌘F opens the same find bar a document has (`composites/find-bar.tsx`), over the code: match case, whole word, regular expressions, a count, ⌘G and ⇧⌘G, and a replace row; CodeMirror's own search steps and replaces (`features/files/code-find.ts`), its panel never opened.

**MDX.** A note's menu offers Upgrade to MDX (`features/documents/upgrade-mdx.ts`), with a tooltip saying what it trades: the note moves to its `.mdx` name and opens in the file viewer as source, with its syntax checked and soft wrap kept, since it is prose. Source and Preview tabs keep the same CodeMirror editor mounted, preserving edits, selection and undo. Preview compiles the current buffer into an isolated offline guest; local and freshly approved external static HTTPS ESM modules are supported. Stylesheet imports can load local or freshly approved HTTPS CSS, nested stylesheets, fonts and images. Document-level Markdown and JSX images and supported audio/video can also load local or freshly approved HTTPS assets. Main fetches external resources through the existing consent transport; the guest only loads the complete in-memory publication and waits for imported stylesheets before evaluating their dependent modules. Every declared candidate is approved and fetched before the complete graph publishes; native media selection uses only rewritten publication URLs. Resource approvals are origin-specific and scoped to the vault and signed-in account. The approval purpose now explicitly covers executable modules; older diagnostics-data-only grants are discarded and cannot authorize that broader purpose, so a person must approve again after reviewing the disclosure. Guest networking and direct guest navigation remain denied. Loading, empty and error states retain independent Source access and explicit Retry. The guest starts with logical visibility enabled so rendering and native theme changes settle while physically detached; that detached document has no guaranteed usable viewport. The host attaches only after module linking, first mount, runtime two-animation-frame settlement and `flushSync`, with current theme, bounds and currentness checked before attachment ([decision](../adr/0016-mdx-detached-render-startup.md)). Hidden or occluded previews retire their presentation, including pending startup; reappearance creates a new epoch. Shiki's MDX grammar colours it. Downgrade to Markdown, in the MDX strip above the text, moves it back to `.md` under the same rules the upgrade applies; it is off, saying why, while the text holds something only MDX reads (`mdxOnlySyntax`: a top-level import or export, a component tag, a `{…}` expression), since Markdown would show that as plain text.

**MDX links.** A trusted, unmodified link click or keyboard activation goes through main rather than navigating the guest. Local Markdown and MDX links resolve against the source file, with canonical path and private-file fences; stale, hidden or replaced presentations cannot dispatch them. A same-file heading scrolls the current preview without resetting its state, including Unicode, repeated headings and explicit IDs. Another MDX file opens in Source and a heading link lands in CodeMirror. Permitted external links open through the system browser; synthetic clicks, popups and downloads cannot request that opening. Imports remain source-relative and moves never rewrite them: moving a folder preserves imports within it, while moving only an importer can leave a missing-dependency diagnostic. Source remains editable and correcting the imports restores Preview.

**An html file opens rendered.** A `.html` or `.htm` file opens as the page it is, its scripts running (`features/files/html-page.tsx`), and the header's Source toggle shows the same code editor instead; every other text file opens as its text (`initialFileMode`). Switching to the rendered page leaves the source editor mounted, so unsaved edits remain when switching back. The page is served by core's `holi-page://` scheme (`main/vault/page-protocol.ts`), so its relative css, scripts and images load from beside it in the vault. It runs in a frame sandboxed `allow-scripts allow-popups` without `allow-same-origin`, like a vault app's: its origin is opaque, so it has no preload, no Node, no storage, no reach into Holi's document, and no way to read what the scheme serves (no CORS header), only to embed it. Every response is `nosniff`, so a file runs as a script only when it is `.js` and applies as a stylesheet only when it is `.css`, and the scheme never serves a secret, this machine's state, the agent surface or `.git`, nor anything reached through a symlink or a case alias. A link to another page in the vault stays in the frame; a link out of it, or a `target=_blank` one, opens in the browser (`window-guard.ts`). There is no Content-Security-Policy yet: a page may reach the network, as a vault app may. A module script (`type="module"`) and a `fetch` of a file beside the page fail, because both need CORS from an opaque origin.

**History.** A document's header and a code file's carry the same history (`features/history/`): History, an icon button whose tooltip gives the locale-formatted relative time and author of the last change, opens a dialog after GitHub's commits page. A file git ignores that has no commits shows Local there instead. Its commits are grouped by day on a timeline and filtered by author and by time; each row copies its SHA, opens what it changed in the file, or shows the file as it left it, all in ReUI's code block (`lineDiff` against the commit's parent; Shiki with the grammar `editor/languages.ts` picks, plain past 300 KB). The code block's grammars are written out one per line in `code-block-highlight.tsx`, each its own lazy chunk; a new language is a new line there. Binaries stay out of the link graph.

**Ask the agent.** The message is your instruction, then `[From <path>, lines 12-18]` and the passage quoted with `> ` (`askPrompt` in `lib/ask-agent.ts`, which the plugin api re-exports).

**Saving.** Written after 600 ms of quiet and when the window loses focus.
Ordinary tab closes flush only the documents they remove and conservatively flush
unowned buffers; a retained deleted note does not block closing an unrelated tab.
A rename, move or delete, a branch or vault switch, and quit still flush globally
and stop if any required save fails. ⌘S saves every buffer, commits and pushes.
Invalid frontmatter YAML or file syntax holds the save, on blur too; a flush writes
anyway.

An intentionally deleted Markdown file is not recreated by a retained editor’s
save. A failed close identifies the affected document and leaves unsaved text
mounted. Its recovery actions are Retry, Copy Markdown (including frontmatter),
and Discard and close, which requires confirmation. Cancelling discard preserves
the draft. Confirmed discard drains pending writes and prevents later cleanup
from saving the discarded text; it does not weaken global flush protection.

**External writes.** A dirty rich-text note merges its last loaded or saved body, local edits and incoming disk text. Non-overlapping changes combine automatically. Overlaps stay in the same note as editable standard conflict markers, with unresolved status; saving and sync do not wait for an agent. Conflicts inside structured Markdown retain that block as opaque source when needed to preserve both alternatives.

Holi asks this machine's selected agent to resolve only overlapping ranges, without approval. Claude Code and Pi run with tools disabled; Codex currently leaves markers because its job adapter does not provide that guarantee. Missing agents, invalid replies and failures also leave markers saved. Replies preserve surrounding text and are ignored if the note changed while the agent worked.

Clean reloads and merged bodies use minimal editor transactions, preserving selection outside the changed range and adding no undo step. Commit tidy alone does not replace the buffer or trigger another write. Saves compare expected disk text before writing; bounded retries reconcile newer content, including during close and queued undo. Persistent write failure blocks a required flush instead of silently publishing an older version.

See [concurrent note merging](../adr/0032-concurrent-note-merging.md), retaining the flush-before-commit requirements of [0018](../adr/0018-lossless-editor-sync.md).

## Rules

- Only normalization counts as our own write. It is idempotent; a `relink` rewrite carries real content.
- Completion chrome is scoped by the `cm-holi-completion` class to outrank CodeMirror, holds no hex, and keeps `icons` on (the table menu styles off it).

## Rejected

- Rendering every binary in place, or converting PDFs to markdown on entry: the agent cannot read them.
- Our own completion engine or a React overlay: Radix menus take focus the editor must keep.

## Code

- `apps/desktop/src/renderer/src/features/documents/`: the documents tab: `document-view.tsx`, `markdown.ts`, `document-extensions.ts`, `document-find.ts`, `document-find-bar.tsx`, `multi-cursor.ts`, `document-agent.ts`, `document-header.tsx`; `rich-text/`: the Tiptap editor, its bubble bar, slash menu and block gutter
- `apps/desktop/src/renderer/src/editor/`: `extensions.ts` (the two stacks), `completion.ts`, `settings-completion.ts`, `languages.ts`, `fence-languages.ts`, `formatting.ts`, `theme.ts`
- `apps/desktop/src/renderer/src/state/doc-changes.ts`: what changed on disk while a tab was not shown
- `packages/shared/src/merge3.ts`, `normalize-md.ts`, `file-kind.ts`, `image-ref.ts`
- `apps/desktop/src/renderer/src/features/files/file-view.tsx`: every file that is not a note or an app

# Vault apps

A vault app is a small web app the vault agent writes on request (a dashboard, a burndown, a CSV
explorer) as a `<name>.app` folder anywhere in the vault, usually beside the notes it is about. It
syncs with the vault like any other content, shows in the file tree as one row, and opens inside
Holi as a tab, where it can read the vault's documents and tasks through a narrow bridge.
A note's menu, and its row menu in the file tree, have **Create vault app**, which has this
machine's agent, Claude Code, Codex or Pi (Pi unsandboxed, with your own permissions), make `<note>.app` from the whole note beside it, leaving
the note as it was, in a session the person can watch and add to ([editor](editor.md)).

## How it works

The plugin boundary and capability rationale is recorded in
[ADR 0013](../adr/0013-plugin-capability-seams.md).

- **An app is a bundle: a directory named `<name>.app` holding `index.html` and
  `app.yaml`**, both at its root, anywhere in the vault except the agent surface, and not inside
  another bundle. Like a note it is identified by its vault-relative path (`Finance/Budget.app`);
  its name is the folder name without `.app`, as a note drops `.md`. `app.yaml` is the "finished"
  marker: an agent writes an app file by file, so the manifest is written last. Its keys are
  `description`, `collections`, `dangerously-allow`, `env` and `commands`, all optional; `holi apps init` writes
  every one with the unused ones blank (`appManifestText`), so the file shows what
  an app can say, and an empty file still finishes the app. The icon is the vault icon map's,
  as for any row. The parser never throws; a typo costs a field, never the app.
- **A personal app is `<name>.local.app`.** The `.local.` marker on the folder makes every file
  in it machine-local, so it never syncs; its name drops `.local.app`, and a rename or duplicate
  keeps the marker. Otherwise it is an app like any other.
- **Discovery is the snapshot.** A bundle's files are in `snapshot.files`, so the app list is
  derived in the renderer with no extra IPC, and an app appears on the next rescan.
- **In the file tree** a bundle is one row with an app glyph that opens the app with a note's
  gestures (click, double click, ⌘-click for a new pane, Enter). →, **Show App Files** or the chevron at the row's right end (shown on hover or focus) expands it
  in place so its files are edited as ordinary files; the leading chevron shows only while it is
  expanded.
  Rename, move, drag, copy, duplicate and delete are the tree's folder operations: a rename edits
  the name without `.app`, and Duplicate makes `Budget copy.app`. A drop on the row lands beside
  it, not among its files. A personal app's row shows like any other, dimmed as a
  local file. See [file tree](file-tree.md).
- **Launchers.** The tree's app row, and **Apps** under Search in the sidebar (and on the rail):
  a page of every finished app, most recently opened first, each on a card (ReUI's c-card-7):
  the app's icon on a plate, whether it is shared through the vault or personal (`.local.app`),
  its folder, its name, its manifest's `description` (read through the surface's `describe`, so
  again whenever the app's files change, with a Retry when it cannot be read) and Open. Card
  skeletons show while the vault loads, and an empty state when there are none. The plate shows
  the app's **preview** once it has one (below), and the icon until then.
- **A card's menu.** Right-click a card, or press the menu key (or Shift+F10) with its Open
  focused: **Open**; **Open beside**, in split view, as ⌥-click does (`openTab` with `beside`);
  **Ask about this app**, a new session beside it with the app as its context (shown only while an
  agent can start one, `AgentsSlot.start`; see [agent sessions](agent-sessions.md)); **Reveal in Files**,
  which brings the Vault sidebar forward and selects the bundle's row
  (`state/reveal-in-files.ts`); **Copy path**, the vault-relative bundle path; **Refresh
  preview**; then **Archive**. The keyboard reaches it through the menu key rather than a ⋯ on
  the card, so c-card-7 keeps its composition.
- **Archive** is `archived: true` in the app's `app.yaml`, written by main (`apps.archive`, UI
  door) with every other line and comment of the file kept; Unarchive removes the key. An
  `app.yaml` that is a symbolic link, or sits under a linked folder, is refused and left as it is. An
  archived app leaves the surface's `instances`, so the Apps grid, the nav menu's Apps group and ⌘K
  no longer list it, and the Apps page lists it under an **Archived** toggle
  in its header, where its menu says Unarchive. It is still a finished app: the tree shows its
  row, a path or `holi apps open` opens it, and nothing is moved or deleted. The toast ("Budget
  archived") offers **Undo** and stays until dismissed, as Mail's archive does, because undo
  beats a confirmation for a removal this easy to reverse. The write is an ordinary edit of a
  synced file, so autosave commits it and teammates see the app archived too: it is the vault's
  launcher list being tidied, not one person's view. Holi had no archive for documents to reuse
  (a task's `archive-done` moves the file); a move would change the app's path, which is its identity, its tab key and the key
  its approvals and records are kept under, and a machine-local flag would not sync, so the
  smallest consistent choice is the manifest key the launchers already read.
- **Previews.** When an app has loaded in a tab and had a moment to draw (1.5 s, then the
  browser's next idle moment), `AppFrame` asks main to keep a picture of it
  (`apps.capturePreview` with the frame's rect): main cuts the window's pixels to that rect with
  `webContents.capturePage`, scales them to at most 720 px wide and keeps a JPEG. A picture is
  taken once per load, and only while the frame is unobscured: the page visible, and the frame
  the topmost element at its centre and 16 px inside each corner, so a menu or a dialog over it
  is never kept. Previews are machine-local, under `userData/app-previews/`, one JPEG and one
  JSON per app named by a hash of the vault's remote and the bundle path (`previews.ts`), never
  in the vault. The JSON holds the bundle's stamp when the picture was taken: the newest mtime
  of its files, `data/` and the log aside, as the approval hash leaves them out, and `app.yaml` too, which says what
  the app is (its description, Archive) rather than how it looks. `apps.preview`
  serves it as a `data:` URL only while that stamp holds, so a change to the app's code shows
  the icon until it runs again, and a change to its records does not. The card shows a
  skeleton while it asks, the picture with `object-cover` from its top left (where an app starts), or the icon. **Refresh preview**
  lets the picture go and asks any frame showing the app to take it again (`apps.forgetPreview`
  and a request `AppFrame` hears); with none open, the icon shows until the app next runs.
  An app that never ran on this machine keeps the icon: nothing renders apps offscreen to
  fill in previews (see Rejected). It reads the registry's `app` surface, not the plugin, so it is
  there only while the plugin is on (`features/apps/`). The claim's Finish this app
  is on the tree's row menu of a draft.
- **New app.** New app asks what the app should do and starts an agent session that builds it;
  Holi writes no file itself. It has four doors, all one hook (`useNewApp`, `features/apps/`):
  the Apps page's empty state, the + in the Apps sidebar, ⌘K, and the Files menu's New, which
  asks for the folder the menu was opened on (a file row's folder) where the others ask for the
  vault's root. It is offered whenever a vault is open and the plugin runs, whatever the state
  of the agent; the Files menu leaves it out on a row whose folder an app cannot be made in
  (`appParentRefusal` in `packages/shared/src/app-bundle.ts`: inside an app,
  a folder named `.app`, `.git`, `node_modules` or `.holi`, the agent’s own folders,
  or a name that could not be told to the agent exactly), the same function
  main refuses by. The + and ⋯ above the tree are not about a row: with such a folder selected
  they ask for the vault's root. The one dialog (`NewAppDialog`, mounted in the shell) has one field. Text
  that shows nothing starts nothing, Enter starts and Shift+Enter breaks the line. What is
  written is a draft kept in memory for the vault: Cancel, Esc and a later New app from any
  door keep it, a second New app while the dialog is open changes nothing, and it goes when the
  session starts or Holi quits. Main decides everything else when Start is pressed, in two
  calls. First `apps.newPrompt` (the UI door only) checks the request and the folder and
  answers the first turn or a refusal with a code: the text shows something and is no longer
  than `NEW_APP_ASK_MAX` (the dialog reads the same number and says how far over a text is,
  without cutting it), and the folder passes `appParentRefusal` and is a real folder at
  exactly that path (`exactPath`, so a link and another spelling of the case are refused).
  Then the agent's service (`AgentService.start`) calls `agent.start` naming no agent, and main
  reads this machine's default from the vault's settings
  ([agent sessions](agent-sessions.md)); the session keeps that agent's own permission
  prompts. A refusal from either call, or a start that throws, shows on the dialog's footer
  with the text kept. The field is read-only while a start is under way. When the vault was
  switched during the start and stopping the session could not be confirmed, a toast in the
  vault it was started in says it may still be running and offers to open it, until it is
  opened or the toast is closed. The first turn (`newAppPrompt` in `shared/new-app-prompt.ts`, called in
  main) holds the person's words as data inside a `<request>` block with a random id, a tag of
  that name inside them defused, and the folder as a quoted identifier
  ([ADR 0070](../adr/0070-new-app-is-a-request-to-the-agent.md)). `holi apps init` still
  scaffolds a bundle for the agent; its page takes the theme's `--background` and
  `--foreground`, so it reads in either mode.
- **Tabs.** An app is the surface `app` with its bundle path as the tab's id, deduped across panes
  like a note (see [tabs and panes](tabs-panes.md)). The bundle is a folder document: the app's
  claim (`renderer/surface.tsx` in the plugin) says a
  `.app` folder with its `index.html` is one, finished once `app.yaml` is there. The tab draws
  the app under a header (`features/apps/vault-app-tab.tsx`): its name and folder, Edit source,
  which opens `index.html` in the pane beside it, and the surface's own header actions, Reload
  (which remounts the frame) and the log. If the bundle disappears under an open tab (a teammate's pull), the tab stays as a
  tombstone (the shared empty state) saying the app was deleted, with Close tab. Deleting from a menu removes the files and closes the tab
  instead. A move of the bundle carries its tab along, like a note's.
- **Serving.** `holi-app://<host>/<path>` is served by a protocol handler rooted at that app's own
  bundle. The host is the bundle path's UTF-8 bytes in hex, split into DNS-sized labels, then a
  fixed `app` label (`appHost`): a path cannot be a host (slashes, case folding), and encoding
  rather than hashing lets main decode the host with no lookup and no collision. The fixed last
  label stops a URL parser reading hex such as `41` as an IPv4 address. Only the entry document is
  rewritten: Holi injects a `<style>` of theme tokens
  (Holi's own theme for the mode, with the vault's resolved theme laid over it, plus the Tailwind
  palette colours either refers to, since a frame has no Tailwind build) and the
  `window.holi` bridge script. Every other file is served byte for byte. The one document not
  read from the bundle is a slash command's runner (below), made from the manifest.
- **The bridge** is `postMessage` from the frame to `AppFrame`, which answers `holi.open` itself
  (the shim sends `{target}`: `mail` and `calendar` (or the older `agenda`) open Google's apps;
  a view registered in this vault by name wins, such as board, settings or history; else a vault file, or an app's bundle as that app; a bare
  name that is neither answers "no such view"; a file is held to what `holi docs open` may show,
  `shownPathOrNull`, so never `.holi/state/` or a secret file) and
  forwards every other method to `apps.call` in main with the bundle it mounted. Reads:
  `docs.list`, `docs.read`, `docs.render` (a note as HTML, inline HTML escaped and only web links
  kept, so a note cannot run script as the app), `tasks.list` (only the tasks the app may read, as
  `docs.list` lists only the notes), `vault.recents`, `docs.search` (names, then
  bodies), `vault.settings`, `vault.members`, `vault.history`, `sync.status`, `agent.sessions`, and, opted into,
  `google.agenda` and `google.search` (`holi.google.agenda({ from, to })`,
  `holi.google.search(query)`, a page: `{ threads, nextPageToken }`). Writes: its own records
  (`holi.store(collection)`), and the vault's shared notes and tasks, each as Holi's own views
  write them (see Writing the vault). `<holi-note path>` is a custom element the shim defines: the
  note rendered, themed and live. The theme is ambient CSS variables, not a call.
- **Writing the vault.** An app changes shared content directly, with no approval step: trust
  is vault membership, as for an edit by hand, and the change syncs like one. Each write is
  the same change made elsewhere. `tasks.complete` is the board's checkbox. `tasks.update`
  (`holi.tasks.update(path, patch)`) is the board's field edit: the patch is read by
  `parseTaskPatch`, so an app cannot write a task the board would refuse, and `done` is
  completion, as on the board. It sets fields only; a task's body is a note write.
  `tasks.create` is the board's quick add, and like it makes a private task
  (`task.<slug>.local.md`) unless given `shared: true`; an app may write a private task where it
  may write the shared one, and no other local file. `docs.write` (`holi.docs.write(path, text, base)`)
  writes a whole `.md` note over `base`, the text the app read, or `null` for a note that
  must not exist yet; a note that has changed since (a pull, the agent, the person typing)
  is refused as a conflict and nothing is written, so an app never overwrites what it did not
  see. The text is the revision because the app already holds it and nothing else about a file
  says for certain it is unchanged. The check and the write run under the file's lock in main
  (`withFileLock`), so two app writes over one base give one write and one conflict. The
  editor's save and a pull do not take that lock: one landing between the check and the
  rename is overwritten, a window of one file write, and history keeps what it wrote. A file a
  running plugin claims is written as its claim allows (`SnapshotClaim.checkNoteWrite`), so core
  names no plugin's format: on a task file `docs.write` changes the body only, its frontmatter
  must parse to the fields the file has, so a field change goes through `tasks.update`'s rules,
  and a new task through `tasks.create`. With the tasks plugin off, a task file is a note. A refusal reaches the app as an `Error` whose `code` is main's verdict
  (`CONFLICT`, `FORBIDDEN`, `NOT_FOUND`, `BAD_REQUEST`, and `PRECONDITION_FAILED` with
  `vault-not-open` when Holi no longer has the app's vault open), so an app matches the code,
  not the words. None of these is open to the agent, which writes files with
  its own tools (`holi tasks complete` aside, for the recurrence rule, and `holi tasks create`).
- **Push.** `holi.on(topic, fn)` hears `docs`, `tasks`, `sync`, `agent`, `recents`, `history` and
  `store:<collection>`. `AppFrame` posts a topic when its signature changes (`renderer/app-push.ts`),
  never on mount. A push carries no data: the app reads again through main, so every refusal
  still applies, and the signatures leave the agent surface out, so an app is not told a memory
  was written.
- **Slash commands.** An app may add commands to the notes editor's slash menu ([editor](editor.md)):
  `commands:` in `app.yaml` maps each name (lower case, digits, `-`, `_`) to a `script`, a `.js`
  file in the bundle, and an optional `description` the menu shows beside it, with the app's name
  at the row's end. The script calls `holi.command(fn)`. The menu lists every finished app's
  commands while the apps plugin runs, read by main from the manifests (`apps.commands`) and read
  again when one changes in the snapshot, and when main's `commands-changed` event says
  `apps.commands` answers (the vault's plugins start in main alongside the renderer, so the first
  read can come before it is registered). Picked, a command runs in a hidden frame on its app's own
  origin, sandboxed as the tab is but without popups: `holi-app://<host>/?command=<name>` is a
  document main makes, the theme, the bridge, the runner (`COMMAND_JS`) and the script by its path,
  so the script is served and refused exactly as the app's files are. The frame's bridge calls are
  answered as the tab's are (`renderer/bridge-host.ts`), so a command reads what its app can,
  under its app's approvals, and may `fetch`. `fn` gets `{ text, line, path }`: the text the
  command was typed over, the caret's line, the note; nothing more of the buffer. It answers with
  text, which replaces that text, or one of `{ replace }`, `{ insert }` (after the text),
  `{ open }` (as `holi.open`, under the same rule) and `{ agent }` (the ask-the-agent popover, the instruction written
  in), or nothing. The answer is checked (`commandActionOf`) because it came out of the app's code.
  A command that throws, answers something else, or takes more than 10 seconds leaves the note as
  it was and writes why to its app's log, where the agent that wrote it looks. A command shows no
  approval dialog: in an app that declares `dangerously-allow`, its Google calls fail until the
  person opens the app's tab once and approves it there. Leaving the vault removes the frames of
  commands still running. The script is
  classic, not a module: the frame's origin is opaque, so a module's fetch is cross-origin and
  would need a CORS header, and a header one opaque origin passes, every app passes, letting each
  read every other's code.
  The document editor lists them after its own blocks, grouped under each app's name
  (`RendererPlugin.slashCommands`, asked on every query, `features/documents/plugin-slash.tsx`). The
  typed `/query` goes first; `text` is empty there, since typing `/` over a selection replaces it,
  and `line` is the caret's paragraph without the query. A text answer is written at the caret as
  markdown, kept on the line when it is one paragraph; `{ agent }` opens the ask prompt with the
  instruction written in, for the person to send or change. A failure also raises a toast that
  names the command and points at its app's log. The tab's frame and a command's frame answer the
  bridge through one module (`renderer/bridge-host.ts`).
- **One person's data is opt-in, twice.** `google.agenda` and `google.search` read the Google
  account of whoever has the app open, not the vault's; an app can keep what it reads in records
  that sync to every member, or send it over the network. So the app declares
  `dangerously-allow: [mail, calendar]` in `app.yaml`, or as a map giving each one a reason
  (`{ calendar: To show your next meeting }`, plain text, at most 200 characters) that the dialog
  quotes "in the developer's words" (without the flag the call fails and names it), and each person approves the app in a dialog before its frame loads. The dialog is a security consent and reads as one: in body text, it says plainly that the app can store what it reads and that what it stores may sync to others or leave the machine, and to allow it only if you trust who wrote it. The approval is
  kept in main (`userData/app-grants.json`), never the renderer, which is the process running the
  app. It lapses after 30 days and whenever the app's code (anything but `data/`) changes, whoever
  changed it: approving a teammate's app approves that code, not what it becomes after a pull. A
  personal `.local.app` needs the flag but no approval, while git tracks none of it: its code was
  written on this machine and its records never sync. One someone force-added and pushed is shared
  code with a personal name, and is asked about like any other. An approval names the code the
  dialog showed (a hash of every file, link and folder the protocol can serve, `data/` and the log
  aside), so
  a pull that lands while the dialog is up is asked about again rather than approved unseen.
  The check is a field on the capability (`appGrant: 'mail'`), so Google's entries never import
  the approvals: the app door's one opener, the apps code, supplies it (`admitApps`), and an
  entry with an `appGrant` is refused at an app door with no check. The same entries open to the
  UI and CLI doors too, where no grant is asked: the views and the agent are this person's own.
- **No location.** Main refuses the browser's geolocation to every page. Electron answers it
  through Google's network location service, which needs an API key and does not answer on macOS
  even with one, so a request would hang until the page's timeout; refused, it fails at once and
  the app can offer a place search or an IP-based estimate.
- **The approval dialog** is asked in the app's own pane, over the app's markup and styles drawn
  blurred and without scripts (`sandbox=""`), so what is approved is seen and nothing of it runs
  first. It quotes the app's reasons, and names who added the app's code and who last changed it
  (`bundleAuthorship`: the first and last commits to the bundle, records and log aside). A name
  links to the person's GitHub profile when their login is known (a GitHub noreply email, or a git
  name that is a member's login), and a short hash opens the bundle's history, the commits
  dialog a document's History opens (`FileHistoryDialog`).
- **Links leave Holi.** A web or `mailto:` link from an app opens in the system browser or mail
  app, whether it is a plain link (main's `will-frame-navigate` stops the frame leaving its bundle)
  or `target=_blank`/`window.open` (the sandbox's `allow-popups` lets it reach
  `setWindowOpenHandler`, which never makes a window). Any other scheme opens nothing.
- **The log.** `log.local.txt` at the bundle's root is the app's console on this machine. The
  bridge shim reports `console.log`/`info` (as `info`), `console.warn`/`error`, uncaught errors,
  unhandled rejections and refused bridge calls, plus `holi.log(...)`: each entry cut to 4000
  characters before it is sent, at most 20 `info` and 50 others a second. `AppFrame` adds a
  `load` line itself as the frame starts each document and refuses one from the frame, so an
  app cannot move where `holi apps console` starts. Main gathers the reports for a second and
  appends them in one write (`log.ts`, one write at a time, never through a link, never into a
  deleted bundle). Each line is timed; a stack continues indented. It keeps the last day and at
  most 500 entries, of which at most 200 are `info`, so a chatty app never pushes its errors out
  (`appendAppLog`). It is for the agent: `.local.`, so it never syncs; not served to the app, not
  readable through the bridge, not in the approval hash, and not watched, so it never triggers
  a rescan. Whatever an app logs is kept on disk for a day where the vault's agent reads it, so
  an app must never log a secret, a token or an environment value. The pane header's log button, beside reload, opens it in a
  new pane; it is disabled until a rescan has seen one.
- **Showing.** The frame is hidden until its document has loaded, then fades in
  (`motion-in-fade`), so a half-styled first paint is never seen; the pane is `aria-busy` until
  then, which is what `holi docs screenshot` waits out; a reload or a mode change starts
  it over.
- **One registry, two doors.** What main answers is the capability registry
  (`main/capabilities/`, see [architecture](../architecture.md)); the apps feature registers
  `store.*` and `apps.*` (`src/plugins/apps/main/capabilities.ts`). Each entry has its params, its refusals, and the doors
  it opens to: the app's bridge, the agent's `holi` CLI (`/cli` on the bridge server), and Holi's
  own UI, which reaches `apps.call`, `apps.grants`, `apps.grant`, `apps.log`, `apps.init`, `apps.newPrompt`, `apps.describe`, `apps.archived`, `apps.archive` and the preview calls. An app sees
  exactly what the agent can inspect from the terminal, written once. At the app door the bundle
  is the frame's, and a `bundle` param is ignored; at the CLI door the agent names it. One
  capability host (`capabilities/dispatch.ts`) runs a call for every door: the clone, the open
  vault's cached snapshot or a fresh scan, and a rescan after a write. The UI and CLI doors call
  its `dispatch`; the app door exists only once the apps code opens it (`openAppDoor`, once per
  process), and `apps.call` calls through what that returns. What core's entries need beyond
  the files (sync, members cached ten minutes, the recents) comes from one services factory
  (`capabilities/services.ts`); a feature's entries close over their own (sessions, Google,
  approvals) when the composition root registers them.
- **State.** An app declares `collections` in `app.yaml`, each with an optional JSON Schema
  subset (`type`, `properties`, `required`, `additionalProperties`, `enum`, `items`,
  `minimum`/`maximum`, `minLength`/`maxLength`; other keywords are ignored). A record is one JSON
  object in one file, `<bundle>/data/<collection>/<id>.json`, keys sorted and pretty-printed so a
  diff shows only what changed. `holi.store(c)` has `get`, `put(value)` (a time-sortable ULID id),
  `put(id, value)`, `delete`, `list` and `query(fn)`, which filters the listed collection inside
  the frame. Main does every write: the collection is declared, the id is one safe filename
  segment with no `.local.`, the value fits its schema and 256 KiB. A file broken by hand is
  skipped and named rather than failing the list. Rename, move and duplicate carry the data with
  the bundle. The agent reaches the same records with `holi store list|get|put|delete`, and the
  check hook asks `holi store check` about a record it wrote by hand.
- **Merging records.** Holi installs a git merge driver for `**/*.app/data/**/*.json` on every
  vault open, in `.git/config` and `.git/info/attributes`, so nothing committed changes and every
  existing vault gets it. It merges field by field: edits of different fields both land; a field
  both sides changed differently, or a record deleted on one side and edited on the other (git
  never asks a driver about that), is an ordinary conflict for reconcile. The driver is a sh shim
  that posts the three versions to Holi (`/merge/record`), and fails to a conflict when Holi does
  not answer.
- **The authoring loop.** A seeded skill (`.claude/skills/vault-apps/SKILL.md`) documents the
  contract. The `holi` CLI gives the agent `holi apps open <path>`, `holi apps init <path>`
  (never overwrites), `holi apps console <path>` (the log from its last `load` line on, or the
  whole of it with `--all`) and core's `holi docs screenshot <path>` (a PNG of the tab as the
  person sees it, [agent config](agent-config.md)), so edit, reload, look and read the console is
  a loop the agent runs on its own. A `PostToolUse` hook (`vault-app-check.mjs`) reports, on every write inside
  a `<name>.app` folder below the session's cwd, a syntax error and its line, a `.ts`/`.tsx`/`.jsx` file nothing will build, a
  `localStorage` call, a missing manifest, and a hard-coded colour. It is advisory, exits 0, and is
  silent when nothing is wrong. See [agent config](agent-config.md) for the CLI and hooks.

## Rules

- An app is a web app the user wrote: it may reach all vault content except the agent surface
  (`AGENTS.md`, `CLAUDE.md`, `MEMORY.md`, `USER.local.md`, `.claude/`, `.holi/memory/`; see the
  [glossary](../glossary.md)). The reason is escalation, not privacy: an app that could write
  `.claude/hooks/google-send-gate.mjs` could make the agent send mail unprompted.
- An app's slash command is not offered, and refuses to run, in a note no app may read
  (`isAppFencedPath`: the agent surface, `.holi/state/`, secret files, any app's records and log)
  or write (`isAppWritablePath`, below). It is given the note's text and may write into it, so
  offering it in `AGENTS.md` or `.holi/memory/` would hand an app the agent surface the bridge
  refuses, and offering it in a `.local.` note or `notes/AGENTS.md` would let its answer land
  where the bridge's writes may not. The bridge's reads and writes use the same predicates. The
  apps plugin supplies the fence to the menu as its commands' `SlashCommand.offeredIn(path)`, so
  core's slash menu knows nothing of apps.
- The agent-surface refusal lives in main (the capability registry), not the renderer. The process rendering
  untrusted code must not be the one deciding what it may read. `read` answers `FORBIDDEN`,
  distinct from `NOT_FOUND`.
- What an app writes is narrower than what it reads (`isAppWritablePath` in `@holi/shared`,
  the one app write rule, behind main's `writablePath`): besides everything a
  read refuses, nothing hidden (`.holi/`, `.claude/`, `.github/`: configuration and machinery,
  each with its own writer), nothing `.local.` (one person's, which a shared app's code must
  not change for them, and which never syncs to show anyone it did), and nothing inside an
  app's bundle (another app's code, or records, which have the store), and no `AGENTS.md`,
  `CLAUDE.md`, `AGENTS.override.md` or `CLAUDE.local.md` in any folder or any case, nor a root agent-surface name in another case: Claude
  Code reads a subfolder's instructions when it works there, so an app that wrote one would be
  instructing the agent. A read of `notes/AGENTS.md` stays allowed. The file must be the
  path as named (`exactPath`): no symlink on the way, the case it has on disk. Nothing deletes,
  moves or renames. None of it asks for consent: the one prompt is for one person's own data.
- This machine's state under `.holi/state/` (`isMachineStatePath`) is refused the same way and left
  out of every listing: it holds the loopback bridge's tokens, and an app holding one could drive
  Holi as the agent does.
- Secret files (`.env`, `.env.*`, `.secrets`, `.secrets.*`, `isSecretPath`) are refused the same
  way, and are local, so never synced. An app gets a secret only by naming it under `env` in
  `app.yaml`: `holi.env(name)` (`env.get`, app door only) reads the vault root's `.env`, with
  `.env.local` winning, fresh on each call, and refuses a name the manifest does not list. The
  person writes the file by hand; nothing in Holi writes it, so a key never passes through an
  app's UI. The network is open, so a declared secret is the app's to send where it likes: the
  declaration is what the person reads before they set the value.
- A key the whole vault shares is shared outside it: each person sets it in their own `.env`.
  Nothing commits a secret, because git history keeps it for good and GitHub's push protection
  refuses a push carrying a known key format, which would stall the vault's sync.
- The frame is `sandbox="allow-scripts"` and never also `allow-same-origin`. Both together let the
  frame drop its own sandbox. The opaque origin is also why `localStorage` throws.
- `AppFrame` identifies a message by `event.source === contentWindow`, never by origin (it is the
  string `"null"`), and the app never names itself: every call carries the bundle the frame was
  mounted with. It refuses a name not in `APP_METHODS` and forwards the rest to `apps.call`,
  which dispatches only into the registry's app door. `apps.call` and `apps.grant` open only the
  UI door, so no name an app sends reaches them: an app cannot call as another, or approve itself.
- The host decodes only to a path `isAppBundlePath` accepts, so a crafted host cannot name the
  agent surface or a folder that is not a bundle.
- One app cannot reach another's files or the vault's: the handler resolves only under its own
  bundle, and `holi-vault://` sends no CORS header, so a frame cannot fetch it.
- The network is allowed and there is no CSP. An app is therefore an exfiltration channel for
  whatever the bridge hands it; the agent-surface rule keeps a prompt-injected app from reaching
  the assistant. If a CSP is ever added it must name `holi-app:`, since `'self'` matches nothing in
  an opaque origin.
- The bridge is injected, not a required tag: a forgotten tag is an app that silently does nothing.
- The injected palette must be complete. Injecting only the vault's overrides gives an unthemed
  vault `:root{}` and an unreadable app. A test pins that every themeable token has a base value.
- Only local authorship opens a tab (`holi apps open`). An app arriving by sync never opens itself.
  The open is an `apps` event carrying the vault's remote, so it opens nothing once you have
  switched to another vault.
- Reload is explicit, never automatic: the ⟳ button, or the agent's `holi apps open` on an app
  already open, run once it has finished writing. Auto-reload fires on the half-written state
  while the agent is still writing.
- No `allow-forms`: a form's submission is blocked before its submit handler runs, so the check
  flags `<form>` and the skill says to handle the click and Enter instead.
- No `allow-modals`: `confirm()`, `alert()` and `prompt()` return at once and show nothing, so the
  check flags them and the skill says to ask in the page instead.
- A personal app is told apart by the `.local.` marker on its folder, which marks every path
  under it. Git already agrees: `*.local.*` has no slash, so it matches the folder. The watcher,
  which ignores local paths so per-turn state files do not storm the rescan, still watches a local
  bundle, or an app the agent writes would not appear until the heal.
- An app inside another app is just files of the outer one; otherwise the outer app could serve
  the inner one's code as its own.
- Records are reached through the store only. The protocol never serves `data/`, and
  `holi.docs.read` refuses any app's `data/`, its own included, so no app reads another's records,
  a personal app's least of all. Both checks ignore case, as macOS's filesystem does.
- Nothing an app reaches goes through a symlink. The protocol, the store and every read through
  the bridge open a path only when its real path is the path as named (`exactPath`), so a committed
  `lib -> ../../.holi/memory` serves nothing and a store collection that is a link refuses reads and
  writes. The same comparison refuses a case alias such as `Data/`. The snapshot never lists a link
  either, so to Holi a symlink is simply not there.
- Records are always objects, because the merge works field by field.

## Rejected

- Keeping apps in `.holi/apps/`: hidden with the dotfiles, so an app the agent wrote was invisible
  in the tree by default.
- A single `name.app.html` file: every existing app is several files, and the agent would write
  one large one.
- A manifest file in the tree pointing at a source folder elsewhere: two places for one app.
- A hashed host with a lookup in main: encoding the path is reversible and cannot collide.
- A generated app id in the manifest: an invented id, where a path already identifies it.

- A per-app shared Yjs doc on a relay: there is no relay.
- SQLite for app state, local or shared: a database file neither diffs nor merges, and a local
  one splits an app's state from the vault it lives in. Personal data belongs in a personal app.
- A record's deletion as a tombstone file, so the driver could keep an edit over a delete: deleted
  records would linger as files for a rare case reconcile already handles.
- Reusing `holi-vault://`: one shared origin with no `.local.` exclusion, so any app could read
  `USER.local.md`.
- Doing the bridge purely in the renderer with existing `notes.read`: makes the renderer the
  security boundary.
- A Deno or Bun sidecar for backends: Electron's `utilityProcess` already ships Node.
- A CSP with `connect-src 'none'`: rules out any app that calls an API.
- Note-embedded app widgets: keeps the editor lean.
- Rendering an app offscreen to fill in a missing preview: an app's frame needs `AppFrame` to
  answer its bridge, so a hidden window would either show a broken page or need a second
  answerer; it would run code nobody opened, an app's load may write records that sync, and an
  app that needs approval must not run before the person approves it. An app that never ran
  here keeps its icon.
- Archiving by moving the bundle under `archive/`, as `archive-done` does for tasks: the path is
  the app's identity, so its tab, approvals and links would all have to follow.
- Slash commands as their own kind of file (`.holi/commands/`), or as `.claude/commands/`: a
  command is code arriving with a pull like an app is, so it is part of an app, under the app's
  origin, bridge, approvals, check hook and log, rather than a second sandbox with its own rules.
- Handing a command the whole buffer: it gets the selection and the line, which is what a
  transform needs, and an app's code is not told more of a note than it asked to change.
- An app store, versioning, or permission prompts for what the vault shares: trust is vault
  membership; reuse is copying the directory. The one prompt is for one person's own Google data,
  which vault membership does not cover.
- An app proposing a change that the person or the agent approves before it lands: a tick in a
  tracker is the person's own act, as on the board, and an approval for each would be a second
  click for every one. Vault membership is the trust, and history keeps every write reversible.
- A revision token beside `docs.read`'s text: the text is already a revision the app holds, and
  a second read shape would break every app that reads a note as a string.
- npm dependency trees in the vault: an app ships its libraries bundled to files.

## Code

- `apps/desktop/src/plugins/apps/`: the vault apps plugin, on by default. Its `main/` holds the
  `holi-app:` scheme (`protocol.ts`), the bridge shim, base tokens, open/init ops, the `apps.*`
  and `store.*` capabilities (`capabilities.ts`), the store (`store.ts`), the approvals
  (`grants.ts`), and its seed: the vault-apps skill and the `vault-app-check.mjs` hook under
  `main/vault/shipped/.claude/`. It opens the app door once it starts, and with it off a vault
  serves no app, while what the vault holds (records, `.local.app`) is still core's. Its
  `renderer/` holds `AppFrame` with the approval dialog, the push signatures (`app-push.ts`),
  the app lists and reload counts (`apps.ts`), and the surface, claim, rail item and pane-header
  actions (`surface.tsx`); its `open` event is the agent's `holi apps open`. Its `shared/` holds
  the bridge vocabulary (`bridge.ts`: `APP_METHODS`, the topics), the manifest (`manifest.ts`),
  a command's answer and its check (`commands.ts`), an app's name and `holi-app:` host
  (`bundle.ts`), and the store's schema subset, ids and log (`store.ts`). Its `main/previews.ts`
  keeps the previews; `renderer/app-previews.ts` takes them and `renderer/apps.ts` holds the
  archived list.
- `apps/desktop/src/main/capabilities/`: the registry, its dispatch and services, the read and
  write fences (`fences.ts`) and core's entries, among them `docs.write`, with note rendering
  (`render-note.ts`).
- `apps/desktop/src/plugins/tasks/main/capabilities.ts`: the task entries an app reaches.
- `apps/desktop/src/main/vault/search.ts`: the vault search behind `holi.search`, shared with
  Holi's own search.
- `apps/desktop/src/main/vault/merge-drivers.ts`: the record merge driver's install;
  `apps/desktop/src/main/vault/git-routes.ts`: `/merge/record`;
  `apps/desktop/src/main/bridge/server.ts`: `/cli`.
- `apps/desktop/src/main/index.ts`: scheme registration, every plugin's included.
- `apps/desktop/src/main/bridge/cli.ts`: the `holi` CLI.
- `apps/desktop/test/app-methods.test.ts`: every bridge method is answered by an app-door
  capability in this build.
- `apps/desktop/src/renderer/src/state/ui-report.ts`: the one report of focus and recents to main.
- `apps/desktop/src/renderer/src/features/sidebar/files-section.tsx`: the folder
  document row an app is.
- `packages/shared/src/app-bundle.ts` (`isAppBundlePath`, `appBundleOf`, `appSuffix`) and
  `packages/shared/src/app-store.ts` (where records and the log live, the record format and the
  field merge): the bundle grammar core keeps, because a synced vault holds bundles whatever
  this machine runs; `packages/shared/src/path-safety.ts` (`isAgentSurfacePath`).

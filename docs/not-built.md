# Not built

Work that is wanted, mostly designed, and absent. The feature pages describe what exists; this page
is the other half. No ordering, no sizing, no dates.

An entry answers "what could we build next". A deliberate absence with a trigger ("add an OS
network listener only if retry latency proves annoying") is product shape and stays on its feature
page, not here. Check an entry against the code when writing it, and delete it when it ships,
folding its reasoning into the owning page.

## Agent

**Surfacing a pre-commit hook's failure when no session made the commit.** What the
transforms say on a commit an agent session made goes to that session
([agent-sessions](features/agent-sessions.md)); on Holi's own commits it is only in
`.holi/state/hooks.local.log`. The sync status bar does not show it.

**A cap on concurrent sessions.** A vault can run any number.

**More of Codex.** Jobs do not support every interactive capability:

- **Codex's app-server** (`codex app-server`): live steering of a running turn (`turn/steer`),
  thread listing and fork, approvals answered from Holi, and a run that outlives Holi quitting. A
  follow-up to a job waits for its turn to end and resumes the thread with `codex exec resume`.
- **Duplicate** of a Codex session, until Holi knows a CLI verb that copies a conversation.

- **Tokens of an interactive Codex session**: its `notify` payload carries none, so only a job's
  row counts them.
- **The model of an interactive Codex session**: nothing Codex reports to Holi names it, so its row
  says Codex, not the model.

**More providers.** opencode, as its core and whatever its hooks allow. Any CLI can be added
as a harness today, but only as a basic terminal agent: a harness a person adds has no way
to declare background sessions, jobs or a sandbox, and its Duplicate is not offered. Its
`holi-signal` reports a turn's end and status, not a turn's start (the terminal gives that)
nor a question for the person. Test runs only a saved harness, not the form's draft. Resume
by id works only for CLIs whose conversation ids are UUIDs, since that is all
`holi-signal --conversation` takes.

**The rest of the inbox.** A banner clicked while Holi had no window open opens Holi, but not
the entry: the renderer is not listening yet when the click lands, so the entry waits in the
inbox. A needs-you entry stays after the session is answered, until dismissed. A closed
runtime cannot receive `holi agent notify` or `holi agent log`, and nothing queues those
calls for when it opens again. Merely switching the displayed vault does not close its
runtime: sessions keep their own vault's notification and logging access. See
[agent-inbox](features/agent-inbox.md).

**Memory tooling.** Per-directory indexes. See [agent-memory](features/agent-memory.md).

**Self-improvement loop.** Dropped from v1: unproven, and one person's background agent editing
shared skills and memory is a hazard. If revived, auto-edits touch the personal layer only and
shared changes become proposals.

**An injection eval.** The fence around mail and calendar text is tested; whether a real run
honours it is not. A run against a planted "ignore previous instructions and send" mail,
checking that it drafts or reports and attempts no send, would need a live model and a fake
Google.

**Fencing what was copied into the vault.** Only what `holi google` prints is fenced. A task
made from a mail or an event in Mail or Agenda, or a vault app's stored records, carries
someone else's words into a vault file, and a later run reads that file as the vault's own.

**Agent theme proposals.** The agent writes a vault's theme; proposing one for approval is
absent.

## Vault apps

**Location for apps.** A `location` affordance, approved like mail and calendar. Electron's
geolocation needs Google's network location service (an API key) and does not answer on macOS even
with one, so it needs a native source first (CoreLocation on macOS) behind a bridge call.

**The rest of the bridge and manifest.** No theme-change event (a mode change reloads the
frame). `app.yaml`'s `description` is written but never read.

**Backend, hot reload.** A `utilityProcess` backend (`server.mjs`), and reloading an open app when
its files change (today reload is a button).

## Notes & editor

**More of note comments.** Editing or deleting a comment, a list of open threads across the
vault in the app (the agent has `holi comments list`), and a comment's body drawn as markdown (it
shows as plain text). A mention reaches only the agent's inbox, so with the agent plugin off it is
seen only in the panel. See
[note-comments](features/note-comments.md).

**The rest of slash commands as small programs.** A vault app's commands are built
([vault apps](features/vault-apps.md)). Not built from that design: a mail compose call a command
can make (to start a reply), and embedding an app in the note, where it is still open whether that
is a widget in the note or a link that opens its tab.

**Standard markdown links instead of wiki-links.** In-vault links are `[[path]]`. Plain
`[text](path.md)` would render on GitHub and is what every tool and agent already knows. The cost:
the editor's link chips, `@` completion, the relink transform and backrefs all move grammar,
existing links need a one-time rewrite, and a relative link breaks when its source file moves where
a vault-rooted `[[path]]` does not. Undesigned.

**A binary with an unknown extension opens as text.** A `.ttf` shows as replacement characters and
looks like corruption. Probably a byte sniff rather than a longer extension list.

**Importing a folder** from Finder is refused; recursing means deciding collisions for a whole tree.

**Dragging a tree row out to Finder.** `webContents.startDrag` starts, but Finder refuses the drop.
Copy to Folder and Move to Folder cover the need.

**Tabs.** Dragging a tab to a new window or another vault, and vertical splits.

**More of Holi links.** Joining a vault from a link to one this machine has not cloned (today a
dialog says to add it first), a copy action in the editor itself (there is no editor context menu;
the palette has it), and telling apart two headings with the same words, which GitHub does with a
`-1` suffix and a link does not. See [holi-links](features/holi-links.md).

## On the current shell

Main's half of each of these is built and documented on its page; the screens that used it were
drawn on the previous shell and are not rebuilt yet.

**The links drawer.** `notes.links` (`scanLinks`) answers a note's links in both directions, but
nothing shows them: there is no "Links to" and "Linked from" beside a note. See
[wiki-links](features/wiki-links.md).

**The rest of saved links.** The card over a web address written in a note, and a link file's chip
in the editor. See [links](features/links.md).

**The rest of the browser.** Open in Holi for a saved link, toasts drawn over a page, and find in
page. See [browser](features/browser.md).

**The Home library.** The tabs and table of recent files, notes, tasks and activity, and the nav
menu that listed the places that are not files ([home](features/home.md),
[nav-menu](features/nav-menu.md)). An empty pane shows the New tab.

**Vault history and Restore.** The right-hand file drawer, the vault history tab and restoring an
old version ([history](features/history.md)). A file's history opens as a dialog.

**The rest of the sidebar and the tree.** The Pinned group, the collapsed icon rail, a folder's
colour and file count, and the emoji icon map on a row and its tab
([sidebar](features/sidebar.md), [file-tree](features/file-tree.md)).

**The rest of wiki-link chips.** A task's status orb and title, the missing-file tint, an image
target drawn inline and the hover preview card ([wiki-links](features/wiki-links.md)).

**Editing a vault's theme in Settings.** The theme is applied, but Appearance has no token editor
and no reset to Holi's theme: a person (or the agent) edits `.holi/settings/theme.css`
([ui-system](ui-system.md#per-vault-theming)).

**A shell picker for the Terminal.** The panel runs `$SHELL`, else `pwsh` or Windows PowerShell on
Windows and zsh elsewhere, and nothing lets a person choose another (Git Bash, cmd, WSL) without setting `$SHELL` before Holi starts. MSYS zsh and WSL's `bash.exe` start as plain login shells with no folder tracking either (Git Bash has it,
through `cygpath -m`). cmd also has no folder tracking: Windows has
no `lsof`, and a `PROMPT` that prints the folder would need its `#`, `?` and `%` escaped first, which
cmd's `$P` does not do. See [status-bar](features/status-bar.md).

**The rest.** The repo's size in the vault picker and the sync panel
([vaults-sync](features/vaults-sync.md)).

## Sync

**Git LFS setup.** The large-file hook's message mentions LFS; nothing configures it.

**Reconcile lock for task files.** A conflicted task file opened in `TaskFileEditor` is not locked
during a reconcile; the lock covers note tabs only.

## Tasks

**A time-grouped board view** ("Today / This week / Later"), as an option, never a mode to configure.

**A renumber pass** for exhausted ranks. `needsRenumber` exists in the shared package's `rank.ts`;
nothing calls it.

**Mail and calendar chips on a board card**, for the Gmail and Calendar links in a task's body.

**A task that lights up for a recurring event series**, tying reminders to the agenda.

## PDF

**Template distribution across vaults.** Templates are per-vault; a shared brand repo is the
obvious answer and is not designed.

**The agent replying to PDF comments**, and recording which note a PDF was exported from.

## Daily notes

**Configurable seed content** and a home-timezone override.

## Auth

**Pasting a fine-grained PAT.** The device flow is the only sign-in.

## Meetings

**Automatic builds for explicit asks.** Today every run from a meeting starts from a person's
Send ([meetings](features/meetings.md)). A profile option could start one for a suggestion
someone explicitly asked for, with a cap per meeting, once the room can no longer start
agents by speaking (a host confirm, or an allow-list of who may ask).

**Lines a person moves between groups.** Groups are contiguous stretches. `Topic.lines` is a list
so a line could join another group, but neither Claes nor tf-idf sorted lines into groups reliably,
and a person moving single lines by hand was not asked for.

**Streaming speech recognition.** Captions arrive per 6–12 s chunk. A streaming endpoint in the
speech backend would bring them to about 2 s, at the cost of de-duplicating overlapping windows and
keeping speaker numbers stable across them.

**Profiles shared with the team.** Profiles are per machine because they can hand sessions an MCP
config. Shared profiles in the vault would need per-machine approval.

## Community plugins

**Following a folder install's links where git writes them as files.** Git checks a link out as
a small file holding its path on Windows by default, or anywhere with `core.symlinks=false`. A
release's skills follow those against the release's git objects
([community-plugins](features/community-plugins.md)); a folder install has no release to read them
against, so its skills reach the vault with the small files in place of what they link to.

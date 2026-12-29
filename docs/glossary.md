# Glossary

Canonical terms. When a word is ambiguous, this file wins. Definitions only.

### Vault

A GitHub repository, cloned locally, holding markdown documents, tasks and agent config. Its
identity is its remote (`owner/repo`); there is no vault id. A **personal vault** has one
collaborator, a **shared vault** several. Each usable managed vault remains active in Holi
regardless of which one the UI currently displays.

### Managed vault root

`~/Holi`, the directory Holi clones into as `~/Holi/<owner>/<repo>`. Not user-configurable;
`HOLI_VAULT_ROOT` overrides it for development and tests. Holi never adopts a checkout made
elsewhere.

### ActiveVault

One managed vault’s live runtime in main: its git handle, watcher, cached snapshot and
sync timers. Each usable managed vault has its own `ActiveVault`, regardless of which
one the UI displays. Switching selects a runtime without replacing the others; removing
its clone or quitting closes it. Not called a "vault session", because a **session** is an
agent session (below).

### Membership

The repo's GitHub collaborator list. Holi defines no roles and enforces no access control; GitHub
does, at push time.

### Document

A `.md` file in the vault, named by its vault-relative path. The file is the document.

### Task

A file named `task.<name>.md` in the folder it is about. Frontmatter carries `status`, `start`,
`due`, `priority`, `estimate`, `tags`, `assignees` (GitHub logins), `reminder`, `recurrence`; the
body is the description. The path is its identity
and the filename prefix is what makes it a task. See [tasks](features/tasks.md).

### Private task

A task named `task.<name>.local.md`: a [local file](#local-file), on the board of the machine that
holds it and no one else's. New tasks are private by default; sharing one renames it to
`task.<name>.md`, a **shared task**, which syncs. Only the file's own name makes a task private: a
task file inside a `.local.` folder is a plain local file. See [tasks](features/tasks.md).

### Lane

A task's workflow position on the board: its status column.

### Status

A task's state: one of the vault's statuses in `.holi/statuses.yaml`, by default `backlog`,
`todo`, `doing`, `review` or `done`. Each has a **category** (`backlog`, `unstarted`, `started`,
`review`, `completed`) that says what it means; a task is **open** unless its status is
`completed`. See [planning](features/planning.md).

### Project

A folder-backed grouping of tasks, selected by a task's exact containing folder. The vault root is
also selectable as **No project**; nested folders are distinct projects. Projects are discovered
from folders and task paths, not stored as separate records. See [planning](features/planning.md).

### Autosave commit

A local commit made when editing goes idle. It keeps the working tree clean so a pull can
always merge, and pushes within seconds. See [vaults-sync](features/vaults-sync.md).

### Flush

Writing a dirty buffer to disk, which comes before the commit. **Dirty buffer**: the editor holds
text the file does not; only a flush fixes it, and it is the only state that can lose data. **Dirty
tree**: the file holds text the last commit does not; an autosave commit fixes it. The renderer
flushes and main commits. Blur and tab close flush; a vault switch flushes the departing
vault’s buffers without forcing a commit or push. Quit flushes and commits every active
vault, then attempts to push each within its budget.

### Push

Sending local commits to the remote. Automatic, on a short coalescing timer, or requested
explicitly by a save or settlement action. Quit attempts to push every active vault;
switching the displayed vault does not force a push. There is no publish step.

### Reconcile

Settling a conflict. A pull that conflicts changes no file. The sync item in the status bar then opens
a panel that names the files, where you try again or ask the vault's default agent to reconcile. Asking
opens the merge in the vault folder and hands it to an agent session, and nothing is committed or synced
until the merge is finished or abandoned. See [vaults-sync](features/vaults-sync.md).

### 3-way reload

Combining the last loaded or saved text (the **base**), local edits and incoming disk text. Non-overlapping rich-text note edits combine automatically. Overlaps stay in the same saved note with conflict markers until an optional tools-disabled agent answer or a person resolves them. See [editor](features/editor.md).

### Wiki-link

`[[folder/note.md]]`, optionally `[[path|Label]]`. A vault-relative link for
notes and tasks, tracked for inbound references and rewritten on rename or move.
Ordinary Markdown links also navigate inside the editor, but are not wiki-links
and do not receive that tracking or rewriting. A **Holi link** points in from
outside. See [wiki-links](features/wiki-links.md) and [editor](features/editor.md).

### Holi link

`holi://open?vault=<owner/repo>&path=<path>&heading=<slug>`: a link from chat or email that opens
Holi on that vault and note, at the heading when it names one. See
[holi-links](features/holi-links.md).

### Reminder

A task frontmatter value that fires a local notification: always an absolute moment, which the
date picker can compute relative to `due`. Evaluated by the running app; missed fires catch up on launch. The delivered
watermark is machine-local, so a fire never makes a commit.

### Recurrence

A rule that rolls a completed task forward to its next occurrence by rewriting its file.

### Agent

A coding agent Holi can run: Claude Code, Codex, Pi or a custom CLI harness. The selected
provider comes from machine settings, with an optional vault default.

### Session

A run of a provider in a vault. Claude Code owns its background sessions; Codex and Pi
runs are owned by Holi. Agent tabs provide terminal access. Switching the displayed vault
does not stop sessions. See [agent-sessions](features/agent-sessions.md).

### Inbox

Where the agent asks for the person's attention: `.holi/state/inbox.local.json`, machine-local,
filled by `holi agent notify`, needs-you and mentions, and shown as the Inbox at the top of the
sidebar's Agents mode. See
[agent-inbox](features/agent-inbox.md).

### Work log

`.holi/state/log/<YYYY-MM-DD>.local.md`: one line per thing the agent did that day, written by
`holi agent log` and `holi agent notify`. Machine-local, kept 30 days. See
[agent-inbox](features/agent-inbox.md).

### Expiring memory

A memory with an `expires` stamp (a date, or a local `YYYY-MM-DDTHH:MM`): true for a while. Past
it, it is hidden from the index and the session overview; a personal one is then deleted by Holi,
and a shared one is proposed for deletion by the memory lint. See
[agent-memory](features/agent-memory.md).

### Comment thread

A conversation about a passage of a note, anchored to a quote of it, open until resolved. A note's
threads live in its **sidecar**, `.holi/comments/<note path>.json`, committed and synced beside the
note, never in its text. See [note-comments](features/note-comments.md).

### Ask

Text sent from Holi to a session (a selection, a task, a mail thread). It lands in the input as a
bracketed paste with no Enter, so Holi never submits a draft the user was typing. A reconcile or a
stuck push is the exception: it submits its instruction as the first turn of its own session.

### Provider

A coding agent Holi can run a session in: Claude Code, Codex, or Pi. Its core is the command a
terminal runs; what else it can do (sessions its own supervisor runs, hooks that report turns, a
context reading) are its capabilities, and the UI offers only what a session's provider has. See
[agent-sessions](features/agent-sessions.md), Providers.

### Session Holi runs

A session of a provider with no supervisor of its own (Codex or Pi): its CLI in a PTY Holi owns,
named by Holi's id (`p` and twelve hex digits), alive as long as that process. Its turns are read from its
hooks and its terminal's signals, never its text.

### Agent surface

The files that configure the agent rather than hold content: `AGENTS.md`, `CLAUDE.md`, `MEMORY.md`, `.holi/memory/`, `USER.local.md`, and all of
`.claude/`. Writing them changes what the agent does next, so anything
less trusted than the user (a vault app, a hook) is kept off them.

### Link file

A web address saved in the vault as `link.<name>.md`: `url` in its frontmatter, what it is in its
body, its name the page's title as a file name. The page itself is never stored; its preview is fetched live. See
[links](features/links.md).

### Local file

Any file with `.local.` in its name, or anything under a folder with `.local.` in its name, and
any secret file: `.env`, `.env.<x>`, `.secrets` or `.secrets.<x>`, in any folder.
Machine-local: shown under _show hidden files_, never synced. The path is the whole rule. A
file whose own name carries the marker is shared by the rename that takes it out (Share with the
vault, in the [file tree](features/file-tree.md)), and a person can have their new files start
local.

### Secret file

A `.env`, `.env.<x>`, `.secrets` or `.secrets.<x>`: a local file no capability may read. A vault app
gets one of its values only by declaring the name under `env` in its `app.yaml` (`holi.env`), from
the vault root's `.env` with `.env.local` winning.

### Vault app

A web app the agent writes as a `<name>.app` folder anywhere in the vault, opened as a tab in its
own origin and reaching the vault only through the `holi.*` bridge. See [vault-apps](features/vault-apps.md).

### Community plugin

A plugin from another repository, with a `holi-plugin.json` at its root or in a folder named after
it (a repository can hold several): installed on this machine, run as its
own process, and opening the files it names in a tab framing its local server. See
[community-plugins](features/community-plugins.md).

### Pin

A vault's record of the community plugin it uses, `.holi/plugins/<id>/manifest.json`: the manifest
plus the repository, the plugin's folder in it and the commit every member is offered.

### Per-turn context

What the `UserPromptSubmit` hook adds to every prompt: the note focused in the editor with the
lines selected in it, and what changed since the session's last turn that the session did not
change. Nothing else the agent could find itself. See [agent-config](features/agent-config.md).

### Automation

A machine-approved prompt with time or event triggers that starts an agent session while its
vault is open. Its definition is shared in `.holi/schedules/`; approval and run history are
local. See [automations](features/automations.md).

### Holi

A named, per-vault agent with a soul, memory and its own approval. Holi files are shared in
`.holi/holis/`; runs and approvals are local to the machine. See [Holis](features/holis.md).

### Daily memory review

An optional local review of a Holi's memory after eligible agent work. It saves a proposal
for a person to apply or drop; it is not the vault-wide `.holi/memory/` system. See
[Holis](features/holis.md#daily-memory-review).

### Renderer names

The suffix says what a renderer component is: **Dialog** is a modal, **Sheet** a side panel,
**View** the content of a tab, **Page** a settings page, **Section** a sidebar group. A **feature**
is a folder of `features/` (one screen or area); a **composite** is one of Holi's own reusable
components, built only from stock ones; a **ReUI block** is a page-sized layout installed with the
shadcn CLI and then moved into the feature it becomes. See [renderer](renderer.md).

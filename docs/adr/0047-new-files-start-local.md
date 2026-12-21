# 0047: New files can start local, per person

- Status: Proposed
- Date: 2026-12-21

## Context

Autosave commits and pushes a new file within seconds, so a file is in the vault's shared history
before its author has decided to share it, and git history cannot take it back without rewriting
`main` for everyone. People asked for files that stay private until shared. Others pointed out the
opposite risk: work that never leaves one laptop. The owner settled it as a choice each person
makes for themselves, off unless they turn it on, with no change to what a vault holds and nothing
a teammate's Holi, possibly an older one, would misread.

Holi already has one rule for what stays on a machine: `.local.` in the path, which every vault's
`.gitignore` covers. A saved mail attachment already starts as `<name>.local.<ext>`, and its row
menu already renamed it into the vault.

## Options considered

- A list of unshared paths, in `.git/info/exclude` or a machine-local file: needs no rename, so it
  would also cover what an agent writes. It is a second answer to "is this file local", which every
  reader of `isLocalOnlyPath` (links, mail attachments, apps, subscriptions, the mobile app) would
  have to learn, and a file would change from private to shared without its path saying so.
- An explicit commit step (⌘S publishes): changes sync for everyone in a vault and for edits as
  well as new files.
- A vault setting in `app.yaml` with a machine override, as other settings work: one member could
  turn it on for all, which is the lost-on-a-laptop risk decided against.
- The `.local.` marker put into the name when Holi creates the file, by a setting only this
  machine's settings file can answer.

## Decision

`newFilesStartLocal` is a setting in `.holi/settings/app.local.yaml`, per vault and per machine. It
is the first personal setting (`personal: true` in `VAULT_SETTINGS`): the vault's `app.yaml` does
not list it, a value there is dropped with a warning, and a write to the vault's file is refused.

With it on, Holi names what the person creates with the marker (`keptLocalPath`): a new document
(`Untitled.local.md`) and each file dropped or copied into the file tree from outside the vault
(`deck.local.pdf`). A dropped file with no extension has nowhere to carry the marker and is
refused by name rather than shared.

Main decides both names (`notes.createDocument`, `notes.importFiles`). The renderer never decides,
because its copy of the settings answers the default while it loads or after a failed read. Main
reads the setting through the one settings reader (`readVaultSettings`), which also says when this
machine's file cannot be trusted (`localFault`):

- A file that is missing, empty, whitespace only or comments only answers the default. Holi's own
  writer produces the comments-only file when the last override is reset.
- A file that does not parse as a YAML mapping, or cannot be read from disk, is `unreadable`. Explicit null scalars (`null` and `~`) are not treated as an empty file; only missing, blank or comments-only content defaults.
- A `newFilesStartLocal` that is not true or false is a fault of its own.

Under either fault main fails closed: no document is created and no file is copied in, one toast
says which of the two it is, and Settings, General shows the same sentence with the way out.
Deleting the file is named with its cost, the other overrides on this machine. Nothing sniffs the
text of a file that does not parse.

Sharing is any move that takes a path out from under the local rule: the row menu's Share with the
vault (`keptInVaultPath`), a rename that drops the marker, a drag or a rename out of a `.local.`
folder, a task set to Shared with vault or moved out of a local folder. The guard is in main's
move primitives, `renameNote` and `moveNotes` (`main/vault/share-guard.ts`), so no caller can
forget it. Each takes `share` as a required argument and refuses before anything moves unless it
is true. It decides by what is on disk at that moment: the source's name as the disk spells it,
which closes a different spelling on a case-insensitive disk, and every file a carried folder
holds, listed by the renderer or not. `moveNotes` carries the folders itself, so there is no
second way to move one.

The callers, and where their `share` comes from:

- `notes.rename` and `notes.move`: the person's answer, sent by the renderer. A taken name is
  reported before anything is asked.
- `tasks.move`, which only the UI can call: the person's answer.
- The done-task archive and the daily-note archive: always false. Both keep the file's full name
  under another folder, so neither can share.

The renderer asks through one confirm (`confirmShareAtom`, shown by the shell) from its three
seams, `renameNoteAtom`, `moveNotesAtom` and `moveTaskAtom`. It names the files, belongs to the
vault it was asked in, and answers no when the vault changes or the shell goes away. The move
itself is the ordinary one: inbound `[[links]]` are rewritten and the commit follows. A rename
selects the name up to the marker, so typing a new name keeps the file local. There is no way back
offered: making a pushed file local again would not take it out of history.

What the agent creates is covered by advice, not enforcement. The agent is its own CLI writing
with its own tools, and Holi does not intercept them, parse its output or rename behind it. While
the setting is on, the agent plugin keeps a personal memory,
`.holi/memory/new-files-start-local.local.md` (`plugins/agent/main/memory/new-files-note.ts`), that
tells the agent to put `.local.` before the extension of each document it creates, to say so to the
person, and to leave sharing to them. One function, `reconcileNewFilesNote`, makes the file match
the settings: present with the current text while the setting and memory are on, absent otherwise.
It has one caller, the plugin's memory sync, which runs when the plugin starts for a vault and at
every snapshot of that vault. A settings write reaches it that way: the watcher watches this
machine's settings file, the change is rescanned, and the snapshot follows within a moment. So does
a hand edit of either settings file, a pull that changes the vault's `agentMemory`, and a fresh
clone on a machine that has the setting but not the note. A vault that is not open is put right
when it next opens. Under a `localFault` the file is left as it is, because the setting has no
answer.

- Holi owns the note outright. An edit to it is overwritten at the next snapshot, and the note says
  so. That is the opposite of a seeded file, which belongs to the person once it exists: this one
  is a view of a setting, and a person who wants other wording writes a memory of their own. The
  Memory list in the Agents sidebar shows the note like any personal memory, and an edit made from
  there is reverted the same way.
- The note names what keeps its ordinary name: a file a tool or another file finds by name
  (`package.json`, a `Makefile`, an imported module, a daily note, a file with no extension), which
  the agent creates as it is and says will sync, a file whose name something else decides (a task,
  a skill, a setting, an app, anything under `.holi/` or `.claude/`), and a file that is already
  shared. Holi does not invent an extension for a dropped file either. Without the second line the
  agent would stop writing shared memory.
- It reaches the agent through the memory overview, the `SessionStart` hook a vault already has,
  which lists a personal memory by its title and `description` and prints no body. So nothing is
  seeded or updated in an existing vault. Because the exceptions are in the body, the description
  tells the agent to read the note before it creates a file and names the main exceptions, and the
  title says to read it too, for when the overview is over its cap and drops descriptions.
- The personal part comes last in the overview. A vault whose shared memory alone fills the 3,000
  characters cuts it off, and the agent is then not told. The line the hook prints at the cut
  points at `.holi/memory/index.md`, which lists shared memories only and so never names this
  note.
- Only Claude Code runs that hook. Codex and Pi are given no memory overview by Holi. They read the
  vault's `AGENTS.md`, which says memory is in `.holi/memory/`, so they see the note only if they
  go and read that folder. Nothing was built per agent.
- The note follows `agentMemory` too. With memory off the overview hook is not registered, so no
  agent would be shown the note, and it is removed.
- It never syncs and never reaches the shared index. The `.local.` in its name is the one rule that
  keeps it out of a commit (`isLocalOnlyPath`), and `index.md` lists shared memories only.
- It is advice. An agent can still write `plan.md`, and that file is committed and pushed like any
  other. The window the setting closes for a person stays open for an agent that does not follow
  the note.

Left as they are:

- Folders. A new folder is a `.gitkeep`, which has no content of its own, and its name syncs.
- What plugins create (a task, a link, a vault app, a meeting's notes, the daily note). Each has a
  rule of its own (`task.<name>.local.md` is a private task, `<name>.local.app` a personal app).
- Copies. `notes.copy` does not go through the move primitives and is not guarded: a copy of a
  local file under a shared name is a shared file. Nothing in Holi calls it.
- The mobile app. Its `createNote` reads no settings, so a note made on a phone is shared at
  once, whatever the desktop's setting says.
- Attachments. Nothing saves a file from the editor, so an image is a file like any other: dropped
  in the tree it starts local with the setting on, whatever note points at it. A shared note that
  points at a local image shows it on this machine only, and sharing a note does not share what it
  points at. It does publish the names of the local files it links or embeds: the link text is
  part of the note.

Links need nothing new. A local note is outside the link graph: `@` does not offer it and a
`[[link]]` to it does not resolve, on this machine or any other, until it is shared.

## Consequences

With the setting off, which it is until a person turns it on, nothing changes. With it on, the
person's new documents and dropped files are dimmed in the tree, carry `.local` in their name and
exist on one machine only: no backup, no history, not on their other machines, lost with the
laptop. The agent is asked to name its new files the same way, and whether it did shows in the
tree: a file it made without the marker is not dimmed. The settings row says they stay on this machine, and the confirm says what sharing does.

A vault cannot make this its default, and the settings tab's Vault layer does not apply to it.

Open points for the owner: whether a new folder, task, link and app should follow the setting;
whether sharing a note should offer to share the local files it points at; whether Codex and Pi
should be handed the memory overview, which would also give them this note.

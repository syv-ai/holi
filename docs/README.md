# Holi docs

A registry of how Holi works and why. Each page is short and owns one subject; pages link to each
other rather than repeating each other.

## Foundation

| Page                                | What it is                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [vision](vision.md)                 | What Holi is, its principles, and what comes after v1                                                                          |
| [architecture](architecture.md)     | A map of the system: processes, the vault, the agent, security                                                                 |
| [renderer](renderer.md)             | The renderer's layers, names, test locations and the rules that enforce them                                                   |
| [ui-system](ui-system.md)           | The renderer's design rules: stock components, tokens, focus, motion, drawers, theming                                         |
| [glossary](glossary.md)             | Canonical terms; when a word is ambiguous, this wins                                                                           |
| [not-built](not-built.md)           | Designed and wanted, but absent                                                                                                |
| [refactor](refactor/agent-first.md) | The agent-first renderer refactor: plan, [decisions](refactor/design-decisions.md) and [review findings](refactor/findings.md) |

## Features

| Page                                               | What it covers                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------- |
| [vaults-sync](features/vaults-sync.md)             | Managed clones, autosave commits, pull, push, reconcile, vault git hooks          |
| [history](features/history.md)                     | A file's and a vault's history, and restoring from it                             |
| [activity](features/activity.md)                   | Who changed what lately: the sidebar's popover of recent commits                  |
| [settings](features/settings.md)                   | `.holi/settings/app.yaml`, its schema, the settings tab                           |
| [file-tree](features/file-tree.md)                 | The tree, folders, hidden and local files, icons                                  |
| [auth](features/auth.md)                           | GitHub sign-in, the token, collaborators, access                                  |
| [editor](features/editor.md)                       | Tiptap notes, CodeMirror text files, external writes, completion                  |
| [note-comments](features/note-comments.md)         | Comment threads on a note's passages, the panel, mentions, the agent              |
| [tabs-panes](features/tabs-panes.md)               | Panes, preview and pinned tabs, moving tabs                                       |
| [frontmatter](features/frontmatter.md)             | The frontmatter block, typed rows, schemas                                        |
| [wiki-links](features/wiki-links.md)               | Link grammar, rename, backrefs, the links drawer                                  |
| [holi-links](features/holi-links.md)               | `holi://` links that open a note or heading from chat or email                    |
| [graph](features/graph.md)                         | The vault's notes and links as a graph                                            |
| [tasks](features/tasks.md)                         | Task files, the board, dates, recurrence, reminders                               |
| [planning](features/planning.md)                   | One shared board with folder-backed project filters: Board, List, Table and Stats |
| [daily-notes](features/daily-notes.md)             | Idempotent daily notes and their archive                                          |
| [agent-sessions](features/agent-sessions.md)       | Background sessions, the Agents view, turn review, reconcile                      |
| [agent-config](features/agent-config.md)           | Config layering, the per-vault silo, seeded files, tools, permissions             |
| [agent-memory](features/agent-memory.md)           | `.holi/memory/`, expiring memory, the session overview, the memory lint           |
| [agent-inbox](features/agent-inbox.md)             | `holi agent notify`, the inbox, needs-you notifications, the work log             |
| [automations](features/automations.md)             | Scheduled and event-driven agent sessions, approvals and run history              |
| [holis](features/holis.md)                         | Per-vault agents, their approvals, memory and daily memory review                 |
| [providers](features/communications-providers.md)  | Mail, Calendar and Contacts setup, capability matrix and release checks           |
| [google](features/google.md)                       | Gmail and Calendar per vault                                                      |
| [proton-cli](features/proton-cli.md)               | An opt-in, profile-scoped Proton CLI adapter                                      |
| [pdf](features/pdf.md)                             | Typst export, templates, the PDF viewer                                           |
| [reader](features/reader.md)                       | Word, PowerPoint and EPUB files read in a tab, inert and offline                  |
| [links](features/links.md)                         | Web addresses saved as link files, and the page previews                          |
| [browser](features/browser.md)                     | Web pages in a tab, which the agent drives with `holi browser`                    |
| [vault-apps](features/vault-apps.md)               | Agent-written apps in their own origin, their records, slash commands             |
| [meetings](features/meetings.md)                   | Live captions, minutes by topic, and tasks sent from a meeting                    |
| [community-plugins](features/community-plugins.md) | Plugins from other repositories, run as their own processes                       |
| [command-palette](features/command-palette.md)     | ⌘K: documents, views and the shell's actions                                      |
| [shortcuts](features/keyboard-shortcuts.md)        | The shell's keyboard shortcuts, their table and their dialog                      |
| [nav-menu](features/nav-menu.md)                   | The nav's items, their menu, and Home                                             |
| [sidebar](features/sidebar.md)                     | The sidebar, its two modes, the seam and the profile                              |
| [status-bar](features/status-bar.md)               | The status bar, the bottom panel, its Terminal and Output                         |
| [home](features/home.md)                           | Home: the vault's library (recent, notes, tasks, activity)                        |
| [onboarding](features/onboarding.md)               | First run, creating or joining a vault                                            |
| [updates](features/updates.md)                     | Releases from CI, stable and dev channels, updating skills in a vault             |

## Rules for these docs

- **Code is the authority.** A page describes what exists. Check the code, never the claim.
- **Architecture and feature pages describe the current system, not its history.** No
  dates, changelog or "was reversed" on those pages. ADRs preserve decision history; git
  keeps the edit history.
- **What is absent goes in [not-built](not-built.md)**, and leaves it when it ships. A deliberate
  boundary with a reason stays on its feature page.
- **Significant architectural decisions belong in [ADRs](adr/)**, with their rationale,
  alternatives and consequences. Keep architecture and feature pages current alongside
  changes and link to relevant ADRs instead of duplicating their rationale. Routine
  implementation details do not need an ADR.
- **Do not add explanatory code comments.** Retain functional tooling directives and
  required legal notices. Put design rationale in ADRs, not code comments.
- **There is no server.** A page that implies one is stale.

## Architecture decision records

Read relevant ADRs before substantive codebase planning or changes. Create a record in
`docs/adr/` for a significant choice with durable tradeoffs, such as storage, module
interfaces, security models, external dependencies or deployment strategy.

Use the next available `NNNN-short-decision-title.md` filename; never reuse a number.
Follow the existing format: a numbered title, Status (Proposed, Accepted, Rejected or
Superseded), Date (`YYYY-MM-DD`), Context, Options considered, Decision and Consequences.
Do not label an unresolved proposal Accepted. Preserve accepted rationale as history:
when a decision changes, add a new ADR, mark the old one Superseded and link both ways.
Update the owning architecture or feature page alongside the implemented change.
Existing rationale elsewhere stays useful context; do not relocate it as unrelated
cleanup.

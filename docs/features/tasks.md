# Tasks

A task is a markdown file named `task.<name>.md`, living in the folder it is about. There is no
record, index or task id: the file is the whole task. The vault's statuses are its columns, and
the [planning](planning.md) view shows every task in the vault by them.

## How it works

- **The file.** The filename prefix makes a file a task, so `**/task.*.md` finds them all. The
  path is the identity and the folder is the lane. Frontmatter holds `status` (default `todo`),
  `start` and `due` (stamps), `priority` (`low | medium | high | urgent`), `estimate`, `tags`,
  `assignees`, `reminder`, `recurrence` and `order`, all optional, written in that order. Unknown
  keys are written back verbatim.
- **Statuses are the vault's.** `status` is any word; which words are columns is
  `.holi/statuses.yaml`'s to say ([planning](planning.md)), each status with a fixed category
  (`backlog`, `unstarted`, `started`, `review`, `completed`) that is all the app reasons with.
  Without that file a vault has Backlog, To do, In progress, Review and Done, whose ids are
  `backlog`, `todo`, `doing`, `review` and `done`, so a task written before statuses were the
  vault's needs nothing rewritten. A status the vault does not list still shows (`columnFor` in
  shared): `todo`, `doing` and `done` in the first status of what they meant, anything else in the
  first `unstarted` one, and the file keeps its word until someone moves the task. Open means any
  status not filed under `completed`: the sidebar's Board count, `overdue`, Progress. The file
  format holds only that a status is a word, since the vocabulary is per vault.
- **Urgent** sits above high, and reads as the `p0` label. **`estimate`** is how much work a task
  is: a number and `m`, `h`, `d` or `w` (`30m`, `2h`, `1.5d`, `1w`), a day being eight working
  hours and a week five days when estimates are added up (`estimate.ts`). **`start`** is when work
  begins, a stamp like `due`. The body is the
  description, and its first heading is the title, falling back to the filename
  (`task.fix-login.md` reads "Fix login"). There is no `title:` key. A name Holi makes is
  the title by the shared file-name rule (`fileSlug`, as a saved link's is): lower case,
  dashes, æ ø å written as ae oe aa, other accents dropped (`Møde med Bo` is
  `task.moede-med-bo.md`).
- **Private or shared.** A private task is `task.<name>.local.md`: the `.local.` marker makes it
  a [local file](../glossary.md#local-file), so git ignores it and it never leaves this machine.
  For the person whose machine holds it, it is a task like any other: on the board, reminding,
  recurring and triggering schedules. On no one else's board, since the file never reaches them.
  A shared task is `task.<name>.md`, committed and synced. **A new task is private by default**,
  from `tasks.create`, `holi tasks create`, a vault app's `holi.tasks.create` and the using-tasks
  skill alike, and each takes an explicit shared option (`shared: true`, `--shared`). In the
  planning view, New task's **Sharing** chip starts at Private, and a task added from a column's
  - is private too. Google's Link to task creates private tasks too. Only the file's own name makes a task private: a task
    file inside a `.local.` folder is no task, but a plain local file. `isPrivateTask`,
    `isBoardTaskPath`, `sharedTaskPath` and `privateTaskPath` in `packages/shared/src/task-file.ts`
    are the rule. A new task's name is free only when neither its shared nor its private file
    exists, so either can later be renamed into the other.
- **Sharing is a rename**, through the rename every file takes (`notes.rename`), so open tabs
  follow and a commit lands on either side: dropping `.local.` shares a task, adding it makes the
  task private, which takes it off every teammate's board on their next sync while git history
  keeps the shared version. Sharing rewrites inbound links; making private rewrites only the links
  in this machine's local files (`localLinksOnly`), since a teammate's notes rewritten to point at
  a file they will never have would be a commit of dangling links for everyone. In the planning
  view a private task's card and row carry a muted lock (`PrivateMark`), and an open task's
  Sharing property does both: Shared with vault renames at once, Private asks first, in a dialog that
  says it leaves every teammate's board, that git history keeps the shared version and that
  links from shared notes stop resolving (`features/planning/task-properties.tsx`).
- **A plugin.** Tasks' main side is the plugin `src/plugins/tasks/`, on by default. In a vault
  with it off (`tasks: false` under `plugins` in `.holi/settings/plugins.yaml`, or this machine's
  `.local` twin), the task capabilities and reminders are gone and `holi tasks` answers "no such
  method". The files stay as they are.
- **Claimed in the snapshot.** Tasks claim `task.*.md` (`taskClaim`): main's scanner parses each
  into `snapshot.claimed.tasks`, as `items` and the `broken` ones that did not parse, and keeps
  them out of the notes. The claim is asked before the local-file rule, so a private task is
  claimed while an unclaimed local markdown file (`USER.local.md`) stays a plain file, and the
  watcher watches a local file a claim takes, so a private task reloads live. The `normalize-md`
  commit transform writes a task's frontmatter in canonical key order through the claim's
  `normalize`.
- **Dates are stamps**: `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, local, no timezone. The time is
  optional on `due` and `reminder`, and its absence means "that day", not midnight.
- **Editing a task is editing its file.** A card's title opens it as a tab, its fields drawn as
  labelled properties above the body or in a sidebar beside it ([editor](editor.md)), each change
  a write to the file.
- **Board.** ReUI's kanban (`components/ui/kanban.tsx`; the board is `features/planning/board/kanban-board.tsx`): Todo, Doing and Done are three column
  surfaces (`bg-muted`, rounded, full height, `gap-4` apart in `p-4`), each headed by its name, a
  count `Badge` and a + that opens quick add creating in that column. Inside a column the cards
  are grouped by lane: the vault root first (unlabelled), then folders alphabetically, each
  folder's name heading its first card, with a + on hover that opens quick add in that folder. A
  card is a surface on the column (`--background`, `shadow-xs`) with one-line title; a done card's
  title is struck through and muted. `overdue` and `p1`–`p3` are labels computed at render, drawn
  as coloured text and filtered like tags; clicking a label or tag on a card toggles it in the
  filter. A todo card's check is a plain ring, a doing card's a dotted one in `--task-doing`. A
  timed due is late after its minute; a timeless one once its day has passed. An empty column says
  so inside itself: Todo with "No tasks" (or "Nothing matches" under a filter) and an Add task
  button, the others a quiet "Nothing here". Task files that fail to parse show in a "could not
  be read" strip.
- **The toolbar.** A row across the board's top, in the panel header's style: Search, Filter
  and View (Show Done), still the only three narrowing controls, then a chip per active filter
  whose click takes it off, and New task on the right. Filter is a menu of checkboxes: the folders
  that hold tasks (a task in any chosen one), the people tasks are assigned to (any chosen one),
  and the tags (a task carrying every chosen one). Turning Show Done off drops the whole Done
  column, not just its cards.
- **The check** on a card fills at once, a single calm fade, and strikes the title;
  the status write goes out on the same click and the card moves to Done when the vault re-reads.
  A recurring task rolls forward instead: its check empties again and its due date moves.
  Unticking a done card reopens it to Todo.
- **Deleting** is Delete… in the card's ⋯ menu (on hover) or its context menu, and Delete every
  done task… in Done's header menu; each asks once in a dialog. Git keeps them.
- **Dragging** is the kanban's: a press that moves 10px picks the card up (a click without
  moving opens it), its neighbours make room, and a copy follows the pointer. Between columns
  rewrites `status` (into Done means complete). Dropped among another lane's cards (the lane of
  the card above it, or below it at the top), it moves the file through the rename that rewrites
  inbound [wiki-links](wiki-links.md). **The drop lands where it is shown**: the card takes a
  sparse `order` rank between its new neighbours in that cell, and the rank rides with the status
  or the move, so a drag writes one file. Unranked cards sort last and by title, so a drop below
  one ranks the unranked cards above it too, in the order shown: that happens once per cell. The
  board keeps the dropped arrangement until the writes land. A no-op drop writes nothing.
- **Quick add (⌘T)** is the card it will make: a small note editor (mentions, wiki-links, live
  preview) whose first line is the title, set larger, and whose later lines are the description. It
  opens one line tall and grows when Shift+Enter starts a description. It is a dialog anchored
  near the top of the window, as the palette is, wherever it is opened from. Tab is a wizard: it swaps the
  whole panel for the next field (lane, due, priority, tags) and cycles back to the text; Shift+Tab
  goes back. On a field, ↑/↓ move, and Space, → or a click picks; a single choice then moves on to
  the next field, a tag toggles and stays. Enter on a field returns to the text; Enter in the text
  adds; Shift+Enter is a new line. Escape on a field returns to the text, then closes. The bar at
  the foot is the fields as icons, centred, each showing its value once set. It creates in Todo. Lane is any folder, defaulting to the active note's; typing on lane or tags
  narrows the list or names a new one; an add closes quick add, the text clears and the lane stays.
  ⌘⇧T is the full-create dialog, which opens the result. Both write the whole task in one create.
  The agent writes the file.
- **Completing** is setting a status filed under `completed`, from the checkbox, a drop into a
  completed column, or the status row; `completeTask` in `packages/shared` says what that writes,
  and main reads the vault's statuses to know which ones complete (`main/vault/statuses.ts`). A
  recurring task with a `due` rolls forward: `due` advances to on-or-after today via
  `nextDueCatchup`, keeping its time; the reminder shifts by the same whole-day delta, keeping its
  own time; status returns to the vault's first `unstarted` status. Otherwise it takes the
  completed status it was set to (`holi tasks complete` uses the first one).
- **Reminders and overdue fallback.** While some registered vault runs tasks, closing the window
  leaves Holi in the tray, and Settings > Updates > Open at login starts it at login. Every 60s,
  and once at launch as catch-up, main sweeps every registered vault that runs tasks, open or not.
  An explicit `reminder` fires when due and newer than its per-path watermark; a timeless reminder
  fires at 09:00. Separately, a task with no explicit reminder gets one overdue notification attempt
  when its valid due occurrence becomes overdue, provided the vault's statuses were read and its status
  is not in the vault-defined `completed` category. The fallback is not an additional fire for a
  task with an explicit reminder. Both paths apply the assignee rule below: assigned tasks notify
  only when this machine's signed-in login is among the assignees, and are not marked delivered
  otherwise; unassigned tasks can notify every member running Holi. Each notification names the
  vault its task is in. More than 3 fires in one sweep become a summary per vault, never one across
  vaults; up to 3 titles are named, and a vault with a single fire keeps its own notification.
  Clicking an individual task notification opens that task through the same arrival as a Holi
  link, switching vault if needed; that is the only way the sweep reaches the open window. Summary
  notifications have no task target or click action. Each vault's tasks are read
  from its own clone at every sweep and kept nowhere. Explicit reminder watermarks are per task
  path under `reminders`; overdue fallback receipts are keyed by vault, task path and due
  occurrence, so a changed due occurrence can notify again. These record attempts, not confirmed
  OS delivery: an attempt suppressed by notification preferences or denied by the OS still counts,
  so enabling notifications does not replay that overdue occurrence. Both are stored in that
  vault's machine-local `.holi/settings/app.local.yaml`.
- **Assignees** are GitHub logins (`assignees: [ada]`), the identity a vault already has:
  its members are its repo's collaborators. Like `tags`, a task's assignees are always a list,
  empty when the task is no one's, and an empty list is no key at all. A hand-written `@login` or
  a single login without a list reads the same. One rule in shared says which logins are one
  person (`sameLogin`: GitHub ignores case) and makes every list of them (`cleanLogins`: no `@`,
  no blanks, each person once in the spelling given first). The file reader, the pickers, the
  filter and the reminder sweep all go through it, so `Ada` and `ada` are never two people.
  People to pick come from the collaborators (`github.collaborators`, the ten-minute cache), plus
  the signed-in login and every login a task already names, so the list works offline; it is
  loaded once in the shell (`state/members.ts`). They are offered as a task's `assignees` row,
  quick add's Assignees step (and `@login` in its title, which assigns a member and leaves the
  title without it, while an `@` that names no member stays as written), and the full create's
  Assignees field. A card shows `@login` after its labels, and clicking it filters by them; the
  Filter panel lists everyone some task is assigned to, the signed-in person first, and a task
  matches any chosen person. A login is a name and not an identity: a renamed account stops
  matching, the trade GitHub's own `@mentions` make.
- **An assigned task reminds its assignees only.** The sweep skips a task with assignees unless
  this machine is signed in as one of them (`remindsViewer`, case-insensitive), and does not mark
  it delivered, so handing the task to this person later still fires its reminder. A task with
  no assignees reminds every member running Holi.
- **`@login` in a task's description reaches the person**, the way a comment's mention does
  ([note-comments](note-comments.md)): after a pull merges, Holi diffs the task files it changed
  (with rename detection, so a moved task is compared with itself) and finds those whose
  description now names the person signed in and did not before (`taskMentionAdded`, the
  comment's `@login` grammar; a frontmatter key is never read). A mention that was already there,
  or was taken out, is no news. The agent's inbox gets "_name_ mentioned you in _title_" with the
  line that names them, opening the task ([agent-inbox](agent-inbox.md)). A task has no author
  of its own, so _name_ is the author of the pull's latest commit to the file: their GitHub login,
  as the [activity](activity.md) popover names them (`github/commit-authors.ts`), or the name git
  records when GitHub cannot say (offline, no match).
  Naming someone does not assign the task: `assignees` does.
- **Between machines** shared tasks sync like any file ([vaults and sync](vaults-sync.md)); a
  private one never leaves its machine. The archive-done transform dates a task by its last
  commit, so it never archives a private one.
- **`holi tasks`**: `list` prints each task's status, title and path, ending a private task's
  line with `private`; `create "<title>" [folder]` writes a private task and prints its path,
  `--shared` a shared one; `complete <path>` completes either.

## Rules

- The marker is in the filename, never frontmatter. A pasted `type: task` must not make tasks.
- Privacy is in the filename too, the `.local.` marker, and nowhere else: a `private:` key would
  be a file that syncs while claiming not to.
- A new task is private unless its creator says shared. A task shared by mistake has been pushed
  to everyone; one kept private by mistake costs a rename.
- An app may write a private task where it may write the shared one, through the tasks
  capabilities only (`appTaskPath`). It may write no other local file.
- Done is completion wherever the app writes it: `tasks.update` (the planning view's and a vault
  app's `holi.tasks.update`) and `tasks.move` apply `completeTask` to any status the vault files
  under `completed`, and the frontmatter widget writes its result into the buffer, as does the
  agent's `holi tasks complete <path>`. Only a hand edit of the file can write a bare completed
  status, and that ends a recurring series. A vault app's note write (`docs.write`) to a task
  file changes its body only: the frontmatter must parse to the same fields as the file's, or it
  is refused and names `tasks.update`.
- Task writes (`tasks.create`, `tasks.update`, `tasks.complete`) each check and write a file
  under that file's lock in main (`withFileLock`), so two at once cannot both
  read the same text, and two creates with one title take two names.
- A status is never rewritten for not being listed: showing a task somewhere is display, and only
  a person moving it writes a new status.
- The explicit-reminder predicate and `archive-done` still recognize Holi's default `done` id:
  an explicit reminder on a task using another vault-defined completed status may still fire, and
  `archive-done` does not archive that task. The overdue fallback notification instead reads the
  vault's status definitions and skips tasks in its `completed` category.
- A reminder is an absolute moment. A non-stamp reminder is inert, never an error, so a legacy
  `1d` costs a notification rather than the task. `due` is strict.
- Virtual labels are never stored: `overdue` would be a commit per task at midnight.
- The delivery watermark never enters a committed file, or every fire is a commit and a push.
- A heading edit never renames the file; that would rewrite inbound links on a typo fix.
- A lane move refuses an existing destination rather than suffixing it.
- A reminder on a task with no assignees notifies every member running Holi; with assignees, only
  them.

## Rejected

- A task record with a file projection: two laptops each hold a private record, nothing arbitrates.
- A task index, or MCP task ops: a glob and native file tools are enough.
- Relative reminders (`1d`): cannot say "the evening before", hide an anchor hour, die with no
  `due`. Also a separate `reminder-time` field and a structured reminder map.
- A day-granular `overdue`: it makes the hour on `due` decorative.
- A date library: the grid is small arithmetic in `calendar.ts`.
- A detail panel beside the board: a second buffer over one path races autosave.
- Time-bucket views, per-user columns, presence, task ids, `related[]`.
- Assignees by account id: stable across a rename, but unreadable in the file and unknown to the
  agent and to GitHub's own `@mentions`.
- People in a note's `@` popup: picking one would only type their name, and a team's names would
  push every note down the list. They belong there once `@login` in a note does something. New
  task's description offers them on their own (`@`, [planning](planning.md)), since there a name
  reaches the person.
- Collapsing lanes by depth: a collapsed lane has no single folder to drop into.
- A floating dock at the board's foot for its controls: it covered the last cards and hid what
  the board was narrowed by; a toolbar across the top shows both.
- Syncing note checkboxes with tasks: it couples notes to tasks again.
- A cross-cell drop that keeps the card's old rank: the gap would show one place and the card land
  in another.
- Moving the card to Done as the check is pressed: the reader never sees it complete.

## Code

- `packages/shared/src/task-file.ts`, `statuses.ts`, `estimate.ts`, `completion.ts`, `dates.ts`,
  `calendar.ts`, `labels.ts`, `recurrence.ts`, `reminder.ts`, `rank.ts`, `logins.ts`: the format
  and all the pure rules.
- `apps/desktop/src/plugins/tasks/`, the plugin: `info.ts`, what it is, with the `archive-done`
  transform's toggle; `main/capabilities.ts`, `tasks.list`, `tasks.complete`, `tasks.create` (the
  UI, app and CLI doors, which the planning view, the Google views, vault apps and the agent create
  tasks through), `tasks.update`, `tasks.move` and `tasks.delete`, which apply completion;
  `main/reminders/`, the sweep, tick, watermark and notifications, started as the plugin's work
  across vaults (`start.ts`); `main/archive-done.ts`, `main/task-done.ts`, `main/seed.ts` and
  `main/vault/shipped/`, the commit transform, completing one file, and the seeded `using-tasks`
  skill with its deny rules; `main/triggers.ts`, the task trigger source
  ([scheduled-agents](scheduled-agents.md)); `renderer/index.ts`, the task-file claim whose
  `create` is New task in the [file tree](file-tree.md)'s New menu, asking the title first.
- `apps/desktop/src/main/tray.ts`: the tray, core's.
- `apps/desktop/src/main/vault/task-mentions.ts`: a pull's task mentions (`pulledTaskMentions`),
  core's like the comments' and handed to the plugins by `main/index.ts`.
- `apps/desktop/src/renderer/src/state/tasks.ts`: task set, filter, drops, writes.
- `apps/desktop/src/renderer/src/state/clock.ts`: `nowAtom` and `todayAtom`, the minute the overdue labels and the daily note read.
- `apps/desktop/src/renderer/src/features/planning/`: the board, the task dialogs and
  fields ([planning](planning.md)); `lib/board-order.ts`.
- `apps/desktop/src/renderer/src/components/ui/kanban.tsx`: ReUI's kanban, on dnd-kit.

# Planning

The sidebar's **Board** opens one shared planning board over the vault's tasks, drawn in the layout
picked from its menu: **Board** (the default), **List**, **Table** or **Stats**. Folder-backed
projects filter that shared board; they do not have separate overviews or boards.

## How it works

- **The statuses** are the vault's own, in `.holi/statuses.yaml` (committed): the Board's columns
  and the List's and Table's groups, in the file's order. Each has an `id` (what a task file's
  `status` says), a `name` (what the column is called) and a fixed `category`, `backlog`,
  `unstarted`, `started`, `review` or `completed`. The app reasons only with categories, so a
  vault can rename, reorder and add statuses without teaching Holi what they mean. Without the
  file a vault has gr8r's five: Backlog, To do, In progress, Review, Done, whose ids include
  Holi's old `todo`, `doing` and `done`. See [tasks](tasks.md) for what a status means to a task.
- **The statuses file is read through main** like any vault file and re-read whenever the
  snapshot says it changed, so an edit made in the editor, by the agent or by a teammate reaches
  the view the way a task edit does. It is loaded once in the shell (`state/planning.ts`), because
  the sidebar's Board count needs the statuses before the view is ever opened.
- **Board.** One column per status, each a Frame (ReUI's `kanban-board-4`). The columns share the
  pane's width, so the board fits it; only a pane too narrow for every column at its least width
  scrolls sideways, and there is room under the columns so the last card never meets the edge. A
  column's header ends in its count, plain, and red while the column holds an overdue task. A card
  is `kanban-board-6`'s ticket: the title first, then its priority and labels as solid badges (a
  label's colour follows from its name, so it is the same everywhere), when it starts and its
  estimate as a caption, the first assignee, and the due date as a chip, coloured as overdue, due
  within two days or done. A private task's lock says what private means on hover. A done card
  leads with a success check, mutes its title without striking it through and drops its
  priority. Its title opens the task beside the board, in a split, so the board stays in sight.
  Dragging between columns writes `status` through the same task write
  the rest of Holi uses, so a drop into a `completed` column is completion and a recurring task
  rolls forward. Dragging within a column ranks the card (`order`, [tasks](tasks.md)); under any
  sort but Manual the column orders itself, so a drop there writes only the status. A task whose
  status the vault does not list shows in a column (`columnFor`) and its file keeps its word
  until someone moves it. Each column ends in **Add task**, a one-line title field that creates
  in that status and stays open for the next; it is the column's only add, so its header carries
  no + of its own.
- **List** is the tasks grouped by status under collapsible group rows, with Task, Status,
  Assignee, Priority, Due and Tags, and an Add task line in each group. **Table** is the same
  groups under a header with every field, Start and Estimate included, and Display switches
  columns on and off. A row's status is a menu that moves the task.
- **Stats** is the tasks at a glance: Progress, Coming up and Recent activity. Progress is the share
  of tasks in a `completed` status, how many open tasks are overdue, and a bar split by status with
  each status's count (a count opens the List); it shows its numbers even with no tasks. Coming up
  is the next six open tasks with a due date. Recent activity is git's log: commits that touched a
  task file, newest first. Autosave commits say only `Update <path>`, so every entry reads
  "changed"; it reads more once commits say more. Stats counts every task, so the toolbar drops
  its search, filter and sort there.
- **One toolbar**: Search, Filter (project, priority, assignee, labels) and Sort (Manual, Due date,
  Priority, Start date, Title) on the left, as icons until they are used. Search opens a field that
  takes focus; Filter and Sort open their menus, and once either is set its icon is followed by
  its value (`Due date`, `ada +1`). On the right are the people tasks are assigned to, the layout
  menu and **New task**: a title, a description and the task's fields as a row of chips; the new
  task opens beside the board. With Planning focused and visible, ⌘T (Ctrl+T off macOS) opens
  this same New task dialog; hidden and unfocused retained views do not claim the shortcut. The
  description is written as a note is: a small note editor
  (`NoteField`) with the note's formatting, its markdown and `[[wiki-links]]`, and `@` to name a
  vault member, without the slash menu or block handles. It grows with its text up to a cap,
  then scrolls. Enter is a new line and ⌘Enter creates. Its markdown is the task file's body,
  the same text a note would write. A name written there reaches the person with their next
  pull, as a mention in their inbox ([tasks](tasks.md)), but does not assign the task. The
  layout, search, filter and sort are kept for the session, so leaving the Board and coming back
  finds them as they were.
- **A task's fields** (`task-fields.tsx`): status, assignees, priority, start and due date,
  labels (`tags`), project, estimate and sharing, one list drawn as a row of chips in New task and
  as labelled properties on an open task ([editor](editor.md)), where each change writes the file
  at once. A property there is its name and its value, with no icon; an unset value is blank, not
  "Empty". **Project is the task's folder**: no project is
  the vault root, picking one moves the file there (`tasks.move`, inbound links rewritten, the
  tab following), and a new name makes the folder. Dot-folders are never projects. Before it
  writes, the row saves what the editor has pending, since the editor writes the file whole.
- **Every region has its three states**: a skeleton in its shape while it loads, an empty state
  with the one thing to do next, and an inline error with Retry. Task files that do not parse are
  listed above the board with Retry, never hidden.

## Rules

- Projects are exact containing folders, not separate project records; nested folders are distinct.
- The app never writes a status a person did not choose. A status the vault does not list is
  shown, not corrected.
- Avatars are GitHub's (`github.com/<login>.png`), falling back to initials offline; the git
  log's authors are names, not logins, and show as initials.

## Rejected

- A project file or project overview: folders and task paths already supply project membership,
  without a second source of truth or a lead, milestones or project-level metadata.
- Statuses in `.holi/settings/app.yaml`: that file is rewritten whole on every write, so the
  comments a team writes beside its columns would not survive.
- Seeding `.holi/statuses.yaml`: a seeded file is frozen at seeding, and the defaults in code reach
  every vault, old ones included.
- Folder lanes on the planning board: workflow columns are statuses; project folders are filters.
- Subtasks, label colours a person picks and task ids.

## Code

- `packages/shared/src/statuses.ts`, `estimate.ts`: the statuses file and the estimate format.
- `apps/desktop/src/renderer/src/state/planning.ts`: the statuses file, loaded once; the view's
  layout, filter and sort, plus the Board's hidden columns per vault.
- `apps/desktop/src/renderer/src/lib/planning.ts`: filtering, sorting, grouping, progress.
- `apps/desktop/src/renderer/src/features/documents/note-field.tsx`: the description's editor,
  the note editor's preset (`createNoteFieldExtensions`) with `@` for a member
  (`member-mention.tsx`).
- `apps/desktop/src/renderer/src/features/planning/`: the view (`planning-view.tsx`), Stats
  (`planning-stats.tsx`, `progress-stats.tsx`, `activity-timeline.tsx`), the toolbar, the New task
  dialog, task field chips (`task-fields.tsx`) and card actions (`use-task-menu.tsx`); `board/`
  (ReUI's `kanban-board-4`) and `grid/` (ReUI's `data-grid-grouping-1`) are folders of it, each
  entry file carrying its `// ReUI block: @reui/<name>` line.

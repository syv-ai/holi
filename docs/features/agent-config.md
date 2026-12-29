# Agent config

What an agent can read and do in a vault. The built-in agent supports several providers; each
runs with its own tools and permission model. The vault's shared instructions and skills define
what the agent can learn. Only Claude Code's configuration is isolated per vault; Codex, Pi and custom harnesses use their ordinary provider configuration.

## How it works

**A config directory per vault.** Every `claude` Holi runs sets `CLAUDE_CONFIG_DIR` to
`userData/agent-config/<slug>/`, where the slug is the sanitised remote plus 8 hex of its sha1 (the
sanitised half alone is not unique). The machine's `~/.claude` (global settings, skills, plugins,
marketplaces, MCP servers) is excluded by construction, and one vault's plugins never reach another.
It is also the key of the vault's Claude Code supervisor, so the agent list shows that vault's
sessions only. Holi creates the directory when it opens the vault and merges into its
`settings.json`: `disableClaudeAiConnectors` (only when absent), `theme` (dark or light, from the
app's resolved colour mode), a `PermissionRequest` hook that tells Holi of each prompt
(`src/plugins/agent/main/claude/ask-hook.ts`; it runs asynchronously, for two seconds at most, and says
nothing when Holi is closed) and an `env` block with Holi's static paths (`HOLI_BIN`), the one
channel that reaches every background session. It
removes the `statusLine` older versions installed. A theme change reaches a running session on
**Restart** (`claude respawn`).

**The clone is a trusted workspace.** Claude Code reads workspace trust from the config directory's
`.claude.json` (`projects[<path>].hasTrustDialogAccepted`, keyed by the clone's real path), and a
background session starts with stdin closed, so its trust dialog can never show. When Holi opens
the vault and Claude Code is available, it sets that one flag, keeping every other key, and leaves a
file it cannot parse alone.
Holi cloned the repository the person chose into a folder Holi manages, which is the decision the
dialog asks for. Trust is not a tool permission: Claude Code's own permission prompts still gate
every tool call.

**Where hooks find Holi.** Hooks do not inherit bridge credentials from the
supervisor's environment, which may predate this Holi. They walk up from their
current directory to the folder holding `.holi/vault` and read
`.holi/state/bridge.local.env` there (mode 0600), written whole each time Holi opens
the vault and deleted when it leaves: the bridge's port and the vault's token.
Each part of Holi contributes to this map (`bridgeEnv.contribute`). Hooks parse
it key by key, never source it, because a collaborator could force-add one.
`CLAUDE_CONFIG_DIR` stays the agent's config silo only.

**Where the CLI finds Holi.** The agent's executable reads its fixed private
endpoint descriptor outside the vault, independently of cwd. Launch PATH and
`HOLI_BIN`, including Claude's regenerated settings environment, point to that
vault-bound executable. The person's global CLI uses the separate machine
endpoint. Neither executable discovers credentials through `bridge.local.env`.

**Sign-in is lazy.** Credentials are keyed to the config directory, so each vault needs its own
`/login`. The first terminal Holi opens on a directory writes a `.holi-spawned` marker and prints a
notice into its scrollback. Holi never reads Claude Code's sign-in state. A leftover shared
`agent-config/` is renamed whole into the slot of the vault whose path appears in its
`.claude.json` `projects{}`.

**Shared layer, committed.** `.claude/` (settings, hooks, skills), `AGENTS.md` (the vault's
instructions, which Claude Code reads natively, so no `CLAUDE.md` is seeded), and `.holi/memory/`
([agent-memory.md](agent-memory.md)). Claude Code reads them from the cwd. **Personal layer:**
`CLAUDE.local.md` and anything `*.local.*`, gitignored. A session reads `.claude/settings.json`,
`CLAUDE.md` and `AGENTS.md` when its process starts, so a change reaches it on Restart; hooks and
skills are re-read per use. `.claude/skills/` is the vault's one skill folder for every agent:
each Pi process Holi starts with the vault as its cwd gets `--skill .claude/skills`, read when it
starts; a run with no tools and a fenced session get none. Codex reads `.agents/skills` (from its
cwd up to the repository root), `~/.agents/skills`, `/etc/codex/skills` and its bundled skills,
has no launch option for another folder, and sees no vault skills; a custom harness gets none
([ADR 0044](../adr/0044-vault-skills-reach-pi-at-launch.md)).

**Per-turn context is a line or two.** The `UserPromptSubmit` hook prints `Focused note: <path>` from
`.holi/state/context.local.json`, with `(selected lines 12-18; ...)` when text is selected in it,
which main keeps current from the renderer's one report of what the person is looking at
(`ui.report`: the focused note and its selected lines, the open ones, the recents), the same report
`holi vault recents` answers from. A selection is the primary selection's line numbers only, 1-based
and inclusive as `Read` numbers them, never its text: the agent reads the lines from the file, and
nothing a person selected is written to disk. A caret is no selection, and a selection that ends at
the start of a line (a triple-click, `Mod-L`) does not count that line. The renderer reports a selection once it has
held still for a moment, and only when its lines change, so typing reports nothing. The document
editor finds the file's lines by marking the selection's ends and writing the document out
(`selectionLines`, the way a comment's quote is found, [note-comments](note-comments.md)); a code
file's are CodeMirror's own line numbers. The editor that
last changed its selection owns it, and it outlives that editor's unmount, so a selection still
counts while the person types to the agent in the same pane; a vault switch clears it. Typing to the
agent focuses its own view (a session, the Agents home, a terminal), which keeps a note: in a split,
the note beside it, the one last focused there when there are more; alone, the note focused before
it. Any other view in front (the board, a browser tab) reports none. Holi never writes a secret file
(`.env`, `.secrets` and their variants, `isSecretPath`) into the focus file, focused or open, so the
agent is never pointed at one and existing vaults need no hook update. Tasks, backlinks and sync state the
agent finds itself with `Glob`, `grep` and `git`. The line carries no time or count, so the same
focus and selection print the same bytes and do not break the prompt cache.

The second line is what changed since the session's last turn that the session did not change:
`Changed since your last turn, not by you: <paths> (git diff <id> shows how)`. The hooks keep
where each conversation's last turn ended themselves, one file per conversation:
`.holi/state/turn-trees/<session_id>.local.json`, holding `{ "tree": <id> }` (the newest 100
kept, each written to a temporary file and renamed). A `/resume` keeps the `session_id`, so a
resumed conversation still counts from its own last turn; Holi's turn records, keyed by the job id,
do not always follow a resume, and a stale record named the same files at every turn. At `Stop`,
`turn-signal.mjs end` writes the working tree as a tree object, through a scratch index so the real
one is untouched, then sends `/turn/end` and waits up to five seconds for the answer. When that
`Stop` empties the working set, main resumes sync, takes the settle commit and answers with its
tree, and that is what is saved: the commit's pre-commit transforms (the memory index, markdown
normalising, image shrinking, relinking) rewrite files the agent touched, and counted from the
hook's tree those would be named as not the agent's. Five seconds covers the transforms and the
settle commit's one retry a second after finding a pull in flight (`commitNow` answers `busy`
then); a clean tree, a turn that only read, answers at once, with no retry. With no answer (Holi closed,
another session still working, nothing to commit, a commit that failed, or a slow one), the hook
saves its own tree, taken before it told Holi: taken after, it could hold a pull the resumed sync
brought in, which would then never be named. A turn that ended while another session's was still
running can therefore have a file a transform rewrote named once. A conversation's `Stop` and its
next prompt run one after the other, so nothing else writes its file meanwhile and no lock is
needed. At the next prompt the hook diffs that tree against the working tree as it stands, written
the same way: commits since then (autosave makes most edits commits) and work not yet committed
alike. That is the user's edits, a pull, or another session's turn, which is why it says "not by
you" rather than naming who. The agent's own edits are inside the tree it left, and so is what the
user edited while it worked, so neither is reported, and a change is named once, since the next
`Stop` takes it into the tree. A tree is used once: the prompt that reads it empties the file, so a
turn that never reaches `Stop` (an interrupt fires none) leaves the next prompt nothing to count
from. When git fails at `Stop` and Holi gives no tree, the file is likewise saved with none. Either
way the next prompt names nothing, rather than counting from an older tree that would report the
agent's own latest edits. A conversation with no file yet (its first turn, or one from before this hook) falls back to the
session's newest record in `.holi/state/turns.local.json`, found by its job id (the name of
`$CLAUDE_JOB_DIR`), and diffs that record's `end`: the turn's settle commit, or, for a turn that
ended while another session's was still running, a tree of the working tree as it ended. `git diff
<id>` compares with the real index, so it may also list a file autosave has not added yet. Ten
paths at most, then `and N more`;
`.holi/state/`, `.local.` and secret files are left out, and so is a file Holi holds back as too big
to commit, which would otherwise look changed at every turn: both hooks leave exactly the paths main
lists in `.holi/state/held-back.local.json` ([vaults-sync](vaults-sync.md)) out of the trees they
write, so a big file is not hashed at every turn, and out of what is named, so a big file a teammate
committed anyway is still named, and with no such file nothing is left out. Both lines name paths a teammate may have
chosen, so a path is cut at 200 characters, and one a code span cannot safely hold (a backtick, or a
control, format or line-breaking character, which could end the line or hide what it says) is
quoted as JSON with those characters escaped. A session that is not a background one, a conversation with neither kind of
record, or an unreachable base prints nothing. The hook is a shipped one, so a vault created before it gets it with
`holi skills update`.

**Showing a file.** `holi docs open <path>` opens a note, task, PDF, vault app or any file the
vault's snapshot holds in a pinned tab, so the agent can say "here it is" rather than "go to X".
When the agent's tab is the active one, the file opens in the pane beside it, or a new pane, so the
agent stays in view. It refuses a secret file and `.holi/state/` (checked lower-cased as well,
since macOS opens `.holi/State/x` as `.holi/state/x`), so a prompt-injected agent cannot put a
token on screen. The rule is one shared predicate, `shownPathOrNull` in `@holi/shared`, and every
other way something asks Holi to show a path is held to it too: an app's `holi.open`, an app
command's `{open}` result, `holi agent notify --path`, and a click on an inbox entry. It is the CLI door only (an app has `holi.open`) and brings the existing window forward. The addressed vault must have an active runtime and be displayed: every usable registered vault stays active even while another is displayed, but runtime availability is separate from permission to change the view. A background vault's agent-driven open or screenshot is refused rather than switching selection. Explicit user notification and Holi-link clicks may switch vaults.

Main sends an open request with host-assigned provenance and a bounded receipt. Before changing renderer state, a displayed-only request obtains main-side admission for its original display, window and document lease. Local revisions fence selection changes while admission is pending. Main awaits acknowledgement; rejected or expired opens do not report success. Screenshots retain their source presentation before joining the capture queue and recheck it through capture. Closing or reloading that source cannot reopen a replacement window for a queued request. See [displayed-vault navigation](../adr/0033-displayed-vault-agent-navigation.md).

**Seeing a tab.** `holi docs screenshot <path>` is how the agent looks at what it made: a note's
diagram, a vault app. It opens the path as `holi docs open` does (same refusals), but shows the
window without focusing it and the tab without moving the caret into it (`focus: false` on
`vault:open`; opening a tab never focuses its editor, which only a click does), since the person may be typing to the agent that asked; a
minimised window is still restored. Screenshots run one at a time. It then asks the renderer where that tab is drawn over `vault:locate`, answered by id on
`vault:located`. A pane's body carries its tab's `data-tab` (a file's path, `features/shell/split-view.tsx`), and the renderer
answers once that body is on screen, nothing inside it is `aria-busy` (an app frame is, until
its document loads), the fonts and its arrival motion are done, and a short settle has passed
(`lib/settled-rect.ts`), waiting on timers since a hidden page runs no animation frames. Main cuts
that rect from the page with `capturePage` (`main/tab-capture.ts`), so the PNG is the tab as the
person sees it: this vault's theme, their light or dark mode, their pane's size, an app's iframe
included. It is written outside the vault, to `holi-screenshots/` in the OS temp directory: a folder only
this user can enter (refused if it is a symlink or another user's), a file only they can read
(`main/screenshot-files.ts`). A screenshot is read once, in the turn that asked, so it has no place in the
clone, and outside it nothing can commit or sync it and no vault app can reach it. Each write keeps
the newest 20 and drops any older than a day. The command prints the PNG's absolute path for the
agent to read. A tab that has
not drawn within a few seconds is refused rather than captured half-done, and so is one with a
dialog, menu or popover open over the window that does not close within a moment. A path is a file the
snapshot holds or a vault app's bundle (a folder, which opens as the app).

**Seeding.** `ensureSeeded` runs on create, adopt and every open, over a list of seed
contributions: core (`main/vault/seed/core.ts`), and each plugin the vault
enables (`src/plugins/<id>/main/`, through `main/plugin-host/`), the agent's included
(`src/plugins/agent/main/claude/`). The agent's contribution owns `.claude/`: while the agent is
off, no plugin's file or settings fragment under it is written, and turning the agent on seeds
them once, recorded in the seed state as `<plugin>@agent`. Each keeps its files as real files under `vault/once/` and `vault/shipped/`
beside its module, at their vault path, read in through `import.meta.glob` (binaries such as the
brand fonts as `?inline` bytes). A path belongs to one contribution. Merged files go first, so
core's `.gitignore` gets its `*.local.*` line, line-wise, before anything else is written. Then:

- **Once files**: `AGENTS.md`, `.holi/memory/index.md`, `.holi/vault`,
  `.holi/settings/app.yaml` and `app.local.yaml`, `theme.css`, `theme.local.css`, `icons.yaml`
  (core), `.holi/document-templates/**` (PDF). Created if absent, then the user's. One that
  is there but cannot be read counts as present.
- **Shipped files**: `.claude/hooks/**` and `.claude/skills/**`: the agent's hooks and skills,
  Google's send-gate hook and skill, the apps plugin's check hook and skill, the Tasks plugin's
  skill and PDF's two skills. Written only when the
  vault is created (`.holi/vault` does not exist yet), and the vault's from then on: an open never
  writes one, so a deleted skill stays deleted. A plugin's are also written once when it is first
  enabled on a machine that has seeded the vault before; the seed state records which plugins
  this machine has seen, and its first open of a clone only records them. They are plain committed files because a vault
  works in any Claude Code, the web and the desktop app included; a Claude Code plugin would not
  reach cloud sessions or a machine it was never installed on.
- **Merged files** have one owner, which merges what the vault has with what Holi needs; any
  contribution adds to one with a fragment. `.gitignore` is core's: its `*.local.*` lines plus
  any fragment's, appended line-wise, then the OS junk files (`.DS_Store`, `Thumbs.db`,
  `OS_JUNK_FILES` in shared) under a header of their own: they are nobody's files rather than
  machine-local ones. An open merges it, so an existing vault gains a new line on its next open;
  a junk file a vault already tracks stays tracked until someone removes it.
  `.claude/settings.json` is the agent's, merged key-wise
  (`src/plugins/agent/main/claude/settings.ts`). Fragments add hooks, each only where its script is (a hook a
  later release adds is wired when its script arrives), and `permissions.ask`, `allow` and `deny`
  rules: the agent's own (the turn bracket's `turn-signal.mjs` among them), Google's send gate
  and ask rules, the vault-app check and the apps plugin's allow of `holi apps` and `holi store`,
  the tasks deny of Claude Code's `Task*` tools, PDF's allow of `holi pdf comments` and
  `holi pdf typst`, and the community plugin's allow of `holi community path`. The agent's own keys go in only when absent: each `skillOverrides`
  entry, `disableClaudeAiConnectors`, `autoMemoryEnabled`, `awaySummaryEnabled` and
  `promptSuggestionEnabled` (all `false`: no session recap, no next-prompt suggestion),
  `worktree.bgIsolation: "none"` (so sessions edit the vault rather than a worktree of it) and the
  inline `statusLine`. Everything else stays, apart from what a fragment retires by name. A vault turns a default back by setting it here or
  in `settings.local.json`; Claude Code's `/config` writes user settings, which a project value
  outranks. Holi leaves the entire file alone if it is not a JSON object or if the
  hooks, hook groups, permissions or rule lists have the wrong shape. The console names
  the file and any malformed field and warns that Holi could not install its hooks and
  rules there, including the question before sending mail. The memory setting also
  leaves such files alone. If a merged file cannot be read (no permission, text that
  is not UTF-8, or a folder at its path), the failure goes to the console and the rest
  is seeded
  ([ADR 0078](../adr/0078-an-unreadable-gitignore-stops-managed-commits.md)).

Seeding follows a link only to an ordinary place in the vault, for the file and for each folder above
it. Nothing is read or written through a link that leads out of the vault, to a private place (a
local or secret path, `.holi/state`, `.git`, `node_modules`) or to nothing, nor through a linked file
whose target git ignores. When `.claude/settings.json` is such a link it stays, and Holi's hooks and
permission rules go into `.claude/settings.local.json` on each machine, so the person's rules and the
send gate both apply. Of Holi's default keys only `disableClaudeAiConnectors` goes in; the others are
left out. A `.gitignore` that is a link stays one, wherever it leads, and autosave pauses. With `.claude` itself such a link, Holi wires nothing there, the send gate included, and main refuses
an agent's send unless the linked folder has the gate ([google.md](google.md)). Each such
link is logged once per run of the app, with the reason
([ADR 0080](../adr/0080-seeding-stays-inside-the-vault.md)).

**Updating skills and hooks**. A Holi release may ship newer versions; they reach a vault
only when its user asks, with `holi skills update` or the palette's **Update skills**, or on open
when the vault turned on `autoUpdateSkills` ([updates](updates.md)). A file that is exactly a
version some release shipped is replaced: Holi carries the sha256 of every version of every shipped
file it has ever shipped (`seed/shipped-history.json`), including versions no longer current, so an
untouched older copy is recognised on any machine, also with Windows line ends or without its last
newline. Any other file is 3-way merged against a base: the text Holi recorded when it wrote the
file here (`.holi/state/seed-state.local.json`, machine-local), or, on a machine with no record
(a clone made elsewhere), the newest version in the vault's git history whose hash is a shipped
one. A same-line conflict is left as it is with the shipped version (and the base) staged beside it
as `*.shipped.local.*` and `*.base.local.*`. From the palette, conflicts get an agent session whose
submitted first turn merges them and deletes the staged files (`skills.update` answers that turn,
and the renderer starts it through the agent service); until it does, the file stays a conflict.
`holi skills update` and a vault without the agent leave the staged files for a person. Only a file
with no base at all, neither recorded nor in git, goes to the agent without one. The palette reports the outcome as a
native notification. Whether an update would bring anything is asked, writing nothing, whenever a
vault opens (`skills.status`, also `holi skills status`): a file Holi has a newer version of than the
one it last brought here, one that is exactly an older shipped version, or one new to the vault.
Any other diverged file with no recorded base is not counted, since nothing says whose change it
is, and git is not read on every open. While there are some, the nav menu's update item
offers Update skills ([updates](updates.md)). The seed state also records the Holi version that
last wrote shipped files here (`release`), which `holi skills status` and Settings show. Holi's side of a hook is not kept compatible with older scripts: the update
is how a vault gets the current ones. A shipped file that seeding does not reach through its link, or its
folder's, is left as it is; `holi skills status`, Settings and the update's summary say how many.

A missing seed state is normal on a new clone. If an existing state file cannot be
read or its records are damaged, the vault still opens. Holi logs the problem and
leaves the records alone. Skill status and updates stop rather than guessing which
files were deleted. Restore read access, repair the file or restore a backup, then
retry `holi skills update`. An unreadable skill also stops an update, even if Holi
has no record of writing it.

Changing a once file's seed text reaches new vaults only. To tell existing vaults something, use a
shipped skill (through the update), a `settings.json` key or fragment, or a file whose writer
regenerates it (`app.yaml` and the theme files are rewritten whole from the schema on every
write).

**Tool surface.** Native `Read`, `Write`, `Edit`, `Bash`, `Glob`, `Grep`. No MCP server. Holi's
additions are commands in a directory prepended to `PATH`, plus skills that document them:

- `holi <namespace> <verb>`: generic. It posts its argv to the bridge's `/cli`, and main reads
  it against the capabilities open at the CLI door ([vault apps](vault-apps.md)), each of which
  declares its positional arguments and a one-line summary; bare `holi` and `--help` print them
  all and exit 0 (`--help` after a command prints its line alone). An
  argument can also be given as `--name value` (not `google api`'s method and path, which a gate
  reads by position), `--json` prints the value, and nothing may come before the verb. Exit 0 prints the answer, 1 a refusal (its code and a `next:` step), 2 a usage
  error. An answer over 16 KiB is written to `.holi/state/out/` and the command prints its path and
  shape instead ([architecture](../architecture.md) §3). A command that reads a
  body from stdin and was not given one is answered 428 without running, and the script sends
  stdin once (`send --draft <id>` reads none, and `google api` reads it only for `--body -`). A command that is its namespace (`rest`) reads every word after it itself, `--help` too, and may return a program for the script to run in its place (`cliRun`), so that program's stdin, output and exit code are the caller's: `holi plugin <id> <verb>`, a community plugin's verbs ([community-plugins.md](community-plugins.md)). Today: `apps open|init|console`, `skills update|status`,
  `comments list|add|reply|resolve|reopen`, `community path`, `plugin`, `pdf comments|typst`, `google accounts|agenda|search|read|mark-read|star|archive|trash|draft|send|reply|respond|schedule|reschedule|unschedule|api`, `tasks list|complete`,
  `store list|get|put|delete|check`,
  `docs list|read|inspect|render|open|screenshot|create|update|delete|settle`, `sync status`,
  `agent sessions|notify|log|message|version`, `meeting group|context` (a meeting scribe's
  alone: refused for any other session),
  `vault members|recents`. The registry's reads the agent already has as Grep, Read and git
  (search, history, settings) stay app-only rather than grow a second way in. The script is
  generated at `<Electron userData>/bin/holi` for the person's terminal. Holi-launched
  unfenced interactive and background agents receive a separate `holi` executable
  as `HOLI_BIN`, bound to their vault's private endpoint descriptor. Its vault-local
  credential rejects another `--vault` selector, including after changing directory;
  missing, malformed or stale credentials fail without using the machine credential.
  Fenced PTY sessions and scratch jobs receive no Holi CLI: their writes must pass
  through checked copy-back, rather than mutate the vault directly through HTTP
  outside the fence. Claude's regenerated settings also supply the owning vault's
  CLI path to background sessions. Pi and an agent a person added get an executable with a credential of
  its own, from which main refuses what reaches someone
  ([ADR 0083](../adr/0083-an-agents-send-waits-for-the-question.md)); in a Pi terminal session main
  accepts the one command the person said yes to
  ([ADR 0084](../adr/0084-pi-asks-through-holis-extension.md)). Tokens travel
  in a private curl configuration, not URLs or process arguments. The person's
  terminal keeps the machine-wide executable, including inside a vault. These CLI
  credentials do not sandbox native processes' filesystem access or replace native
  permission prompts. A CLI document write exits 0 only when
  pushed; exit 1 preserves a pending receipt (or reports a refusal), and exit 2 is a CLI usage error. All reversible
  or read-only (a record write is a file change in git history) except `google send`,
  `google reply`, `google respond` and a `google api` call that is not a `GET`, which the send
  gate asks about.
- `holi google <verb>`: mail and calendar through main, which holds the tokens ([google.md](google.md)).
- `holi pdf render` for PDF export, the same render as Convert to PDF, and `holi pdf typst`, which prints the Typst binary's path ([pdf.md](pdf.md)).
- Shipped skills: the agent's `memory`, `notify`, `note-comments`, `show-the-user`
  (`holi docs open` and `holi docs screenshot`), `theme` and `holi-feedback` (a GitHub issue on syv-ai/holi,
  labelled `vault-assistant`, through `.github/ISSUE_TEMPLATE/vault-assistant.yml`, left
  unassigned for the team to triage, its context from `holi agent version`); the Tasks
  plugin's `using-tasks`,
  the apps plugin's `vault-apps`, the links plugin's `using-links`, Google's `gmail-calendar`, and
  PDF's `md-to-pdf` and `pdf-comments`.

**What is taken away.** Claude Code tools and bundled skills with no job in a vault are off, from
`settings.json`: `permissions.deny` holds `NotebookEdit`, plan mode, worktrees, `ReportFindings`,
`EndConversation`, `SendFeedback` (which reaches Anthropic, not Holi) and the todo tools
(`TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate`, whose tasks are not the vault's `task.*.md`); `skillOverrides` turns
off the code-work and Claude Code configuration skills (`code-review`, `simplify`, `init`, `run`,
`update-config` and the like), `import-memory`, and `schedule`, whose cloud routines cannot reach
the vault's machine.
`loop` and `dataviz` stay. A deny
outranks an allow in every scope, so getting a tool back means removing it from the vault's
`settings.json`; a skill comes back by setting it to `"on"`, which the merge leaves alone.

**Permissions.** Each agent's native prompts are the permission UX, answered in its terminal.
In a Holi, schedule or community plugin, an allow rule cannot contain nested parentheses,
even inside a path or a quoted command ([ADR 0104](../adr/0104-no-nested-allow-rules.md)).
In a Holi or schedule, a write rule across folders names a literal file, as in
`Edit(**/journal.md)`. For a pattern, name a folder: `Edit(Projects/task.*.md)`
([ADR 0103](../adr/0103-literal-names.md)).

A Claude Code run that Holi starts for a Holi, an automation or a community plugin starts in the
permission mode that asks (`--permission-mode default`), whatever the vault's settings say, and
with an ask rule for each path that steers agents (`RUN_ASK_RULES`): `AGENTS.md`,
`AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md`, `MEMORY.md`, `USER.local.md`, `.mcp.json` and
`.claude/` in any folder, and
`.holi/memory/`, `.holi/holis/`, `.holi/schedules/` and `.holi/settings/`. No allow rule answers
for those; the run waits at Needs you. The rules cover Claude Code's file tools, not what a
program started by an allowed shell rule writes. A build or an action sent from a meeting and a
vault app made from a note carry the same ask rules but no mode: they start in Claude Code's own
default, which is auto mode in current versions, and ask only before writing those paths. Sessions a
person starts, Ask AI on a document and a meeting's scribe carry neither
([ADR 0085](../adr/0085-a-background-run-asks-before-it-writes-what-steers-agents.md)).
The seeded rules ask for `curl`, `wget` and
`holi google send|reply|respond` (one rule per verb) and
`holi google api POST|PUT|PATCH|DELETE` (one rule per method), and allow `holi apps`,
`holi store`, `holi pdf comments`, `holi pdf typst`, `holi community path`, `holi comments list`,
the read-only memory lint (`node .claude/skills/memory/lint.mjs`),
`holi agent notify` and `holi agent log` (asking would stop an unattended run at a prompt nobody
sees, [agent-inbox](agent-inbox.md)). Sending mail is
behind a seeded `PreToolUse` hook that always asks, and main refuses it while that hook is not in place
([google.md](google.md)). The agent's commits pass
the vault's pre-commit transforms like anyone's ([vaults-sync.md](vaults-sync.md)).

Vault path fences and seed ownership follow [canonical path authority](../adr/0017-canonical-path-authority.md) and [the user-owned seed lifecycle](../adr/0010-user-owned-vault-seeds.md).

## Rules

- Never launch with `--dangerously-skip-permissions`.
- Strip any inherited `CLAUDE_CONFIG_DIR` and `HOLI_*` before setting ours.
- Isolate from the machine, not from the vault: a vault may declare its own MCP servers and skills.
- A seed that only runs at creation is a migration that never happens: seed on every open.
- The seed-state file is machine-local. A committed copy would tell a teammate their file is untouched.
- Control which tools exist rather than gating how one is reached: a gate matching tool names is only
  as complete as the last inventory.
- Trust boundary is repo access. The agent can run destructive git; git history is the recovery.
  Do not blocklist git, which reconcile needs.
- Prompt injection through shared vault content is an accepted residual risk.

## Rejected

- A built system prompt or rich per-turn context: duplicates native tools and drifts.
- An MCP server or ops: a documented command returning text or JSON does the job through `Bash`.
- Composing config per launch, or syncing personal config.
- One config directory for all vaults: plugins leak between vaults.
- Reading `.claude.json`'s `oauthAccount` to detect sign-in: it records an account, not a usable credential.
- Copying transcripts from `~/.claude`: rewriting another program's store.
- `--strict-mcp-config`: suppresses the vault's own MCP servers.
- Fetching seed files from the product repo: needs a token, and the binary already has them.
- Sandboxed bash by default: friction, and it gets turned off.

## Code

- `apps/desktop/src/plugins/agent/main/claude/config-dir.ts`: per-vault config dir, workspace trust, first-spawn marker
- `apps/desktop/src/main/vault/seed/`: the seeder (`seed.ts`), its file calls and link rule (`files.ts`), `holi skills update` (`update.ts`),
  every shipped version's hash (`shipped-history.json`, added to by
  `pnpm --filter @holi/desktop shipped-history` whenever a shipped file changes, which a test
  enforces; it also sets the `holi-revision` of a file that has one),
  seed folders (`folder.ts`), core's contribution (`core.ts`, `vault/once/AGENTS.md`), and
  `state.ts`: what Holi seeded, the base an update merges from
- `apps/desktop/src/plugins/agent/main/claude/seed.ts`: the agent's contribution and its `settings.json`
  fragments; `settings.ts`: the merge; `wired-hook.ts`: whether a hook is in place;
  `rejected-settings.ts`: what Claude Code does not accept in a settings file, and `doctor.ts`: asking
  the installed Claude Code about one
- `apps/desktop/src/main/bridge/cli.ts`: the `holi` script, its argv and refusal text;
  `bridge/spill.ts`: long answers to a file; `bridge/server.ts`: `/cli`;
  `apps/desktop/src/plugins/agent/main/claude/routes.ts`: the turn and status-line routes
- `apps/desktop/src/main/bridge/env-file.ts`: `bridge.local.env` and its shell reader
- `apps/desktop/src/plugins/agent/main/claude/vault/shipped/.claude/`: shipped hook scripts and skills
- `packages/shared/src/path-safety.ts`: `isAgentSurfacePath`

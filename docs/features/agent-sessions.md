# Agent sessions

The vault assistant is a coding agent run as it runs itself, in a terminal: Claude Code, Codex,
Pi, or any CLI a person adds as a [harness](#harnesses), one **provider** each. A session is the agent's own TUI, never a re-drawing of it, so any
agent with a CLI can be one. Holi opens terminals onto sessions, reads what they are doing from
signals rather than from their text, keeps its own git out of their way, shows what each turn
changed, and hands them merge conflicts. Configuration is in [agent-config.md](agent-config.md).

## Closing tabs and windows

Settings → General → Agents offers **Kill agent session when closing**, off by default
and stored only on this machine. When enabled, closing an agent tab stops its session,
including split members and bulk closes. Closing a window saves editor buffers and
awaits stops for its open agent tabs, including those hidden behind another tab or
destination. Sessions with no tab and sessions in other vaults are untouched. Switching
vaults, rearranging splits and visiting destinations do not count as closes. Explicit
Quit retains its all-vault shutdown contract.

A failed tab-close stop reports that the session may still run; Sessions provides Stop
for recovery. Failed or timed-out window preparation keeps the window open. Closing one
of several windows leaves the others running. Closing the last window follows the same
confirmed, authenticated buffer-flush and cleanup path as explicit Quit on every platform;
cancellation or failed cleanup keeps Holi usable. There is no background-only mode.
Provider termination remains with the existing lifecycle owners. See [ADR 0034](../adr/0034-opt-in-agent-tab-lifetimes.md) for tab lifetimes and [ADR 0038](../adr/0038-quit-on-last-window.md) for window lifecycle.

## Providers

A provider (`agent/main/provider.ts`) is everything one agent owns: the command a terminal runs,
its per-vault directory, what it seeds. **Its core is enough to run it in a tab**; the rest are
**capabilities**, and the UI offers a feature only when the session's provider has it:

| Capability   | What it gives                                                                    | Claude Code                | Codex                    | Pi                   |
| ------------ | -------------------------------------------------------------------------------- | -------------------------- | ------------------------ | -------------------- |
| `background` | sessions its own supervisor runs, which outlive a terminal and can run unwatched | `claude --bg`              | no                       | no                   |
| `turns`      | hook routes that report a turn's start and end                                   | `UserPromptSubmit`, `Stop` | turn ends, from `notify` | no                   |
| `status`     | how full the context is, and the model                                           | the status line            | no                       | no                   |
| `jobs`       | a prompt run unwatched, sandboxed: in a scratch folder, or the vault's folders   | tools-disabled print jobs  | `codex exec --json`      | no                   |
| `fenced`     | a session in its terminal fenced to a scratch folder, its writes copied back     | no (`background` serves)   | its TUI, sandboxed       | its TUI, unsandboxed |

**Checking one run.** The UI-only `agent.runStatus` capability answers live with a session,
gone or unknown. A failed refresh does not turn the last displayed list into
proof that a run ended. Releasing sync at its safety cap is not a turn end.
A Claude Code run that never appeared live can be reported gone when a successful
check started at least a minute after launch finds no live session, process or
active turn. Holi keeps the unlisted ID for shutdown. If Holi cannot confirm the
previous run’s status, the sidebar names the event automation and explains the wait.
See [ADR 0099](../adr/0099-run-status-before-acting.md).

**Two kinds of session, one list.** A background provider's sessions are its supervisor's, keyed
by its job id (the rest of this page). Any other provider's are **sessions Holi runs itself**
(`host/pty-sessions.ts`): the CLI in a PTY in the clone, named by Holi's id (`p` and twelve hex
digits), alive exactly as long as that process. By default, closing its tab leaves it running and its row
brings it back; Stop ends it. Both kinds are one `sessions` event, each summary carrying its
`provider`, and every `agent.*` verb goes to the kind the id names; one a kind cannot do (Restart
on a live session Holi runs, Duplicate on one whose agent cannot fork a conversation) is refused in
words. Codex's CLI has no verb Holi could back either with: `codex resume` picks up a closed
conversation, and a copy of one is not offered until Holi knows a CLI verb for it. Pi's
conversations are named by Holi (`--session-id`), so Duplicate forks one (`--fork`).

**A background provider's sign-in is a session Holi runs.** `agent.open` with `login` (the
onboarding's first run, [onboarding](onboarding.md)) starts `claude /login` as one, under Holi's
id: once signed in that terminal is a working Claude Code session in the vault, so it is in
Sessions, `agent.sessions` and `holi agent sessions` while its process lives, its row opens it,
closing its tab leaves it running by default, Stop ends it, and it leaves the list when it exits. It is the
only such session a background provider has, and there is one at a time: a second ask gets the
first's terminal, and any other start of one is refused. Nothing reports
its turns (the turn hooks name a background job, and it is none) and its stream is not read for
them, so it reads idle, pauses no sync and records no turn; `holi agent message` refuses it, as
it does every session Holi runs. Restart and Duplicate are not offered on it.

**A session Holi ran stays reopenable.** When it ends with its conversation known (Codex's hook
said its thread; a Pi conversation is the id Holi named it with) and was not fenced, it is kept on
this machine (`<userData>/agent-pty-history.json`, by vault, the latest fifty), and History lists
it with the stopped background sessions. A failed read or write of that file does not hold up
starting the agent, ending a session, leaving the vault or quitting. History shows a session that
could not be saved for as long as the vault is open, and Holi tries again when the history is next
read (which Retry in the notice below does), when the next session ends and once more when the
vault is left. If that fails too, the vault's inbox gets an entry that names the sessions the file
does not hold and the reason ([agent-inbox](agent-inbox.md)). A write that does not finish in time
still holds the quit, because it could land after the vault was left. **A history
that cannot be read is never replaced** ([ADR 0053](../adr/0053-unreadable-machine-files-are-set-aside.md)):
a damaged file is set aside under another name and a new one is started, and a file that a newer Holi
wrote or that cannot be opened is left as it is. `agent.history` says which with its `gap`, and
History shows a notice that earlier sessions cannot be shown, with Retry for a file that was left. The
notice about a file set aside is shown until the vault is left, in the vault that was reading the
history at the time; after that only Holi's log and the file itself tell. Opening it (`agent.open`, or the `agent.respawn` a stopped
background session is brought back with) starts the agent on that conversation again under the
same id: `codex resume <thread>`, Pi with `--session-id`. Before allocating a terminal,
Codex and Pi verify that their native history still contains that exact conversation for
the launch cwd; if not, reopening is refused and the archive entry remains. Pi checks the
session directory selected by the final command, environment and native settings rather
than falling back to history in an unused default directory. A reopened
Codex row keeps its recorded thread id while native admission is pending. That metadata
does not authorize context or completion hooks: those still require the matching native
conversation to be admitted for the current PTY generation.

**A session Holi runs reports its native terminal status** through OSC 7501 when supported
(`host/pty-signals.ts`). A root `blocked` report shows **Needs input** until the agent reports
resolution; typing, quiet output and completion hooks do not answer its question. Native working
turns stay in the turn bracket until an explicit resting report, so sync remains paused and
fenced files are not copied back early. A `clear` report removes the status without completing
a turn. Without a native report, Enter outside a paste begins an inferred turn and five seconds
without output ends it. Bells, notifications and assistant prose never establish pending input.
These signals drive the status dot and sync pause, not chained work.

**Codex**, run as `codex -c notify=[…]`: a command-line override that installs Holi's hook for
that run and writes nothing into `~/.codex`, whose sign-in and config stay the person's. The hook
is one inline shell command, like Claude Code's status line: Codex runs it at each turn's end with
the turn's JSON, and it posts that to the bridge's `/codex/turn-end` with the session's id, which
the PTY's environment carries (`HOLI_AGENT_SESSION`). Holi takes the session's name from
its first ask. A generation-scoped `SessionStart` hook admits its native thread UUID for
Resume (`codex resume -- <id>`) and document context. Holi reconciles that hook and the
scratchpad guidance hook in `<vault>/.codex/hooks.json`; Codex's native hook trust
prompt is not skipped. Codex reads the vault's `AGENTS.md` itself. Holi does not use
`UserPromptSubmit` to infer turn starts. **Resume a Codex conversation**, in the menu on
the Sessions +, opens `codex resume`, Codex's own picker.

**Jobs** (`host/jobs.ts`) are how a provider without a supervisor runs a prompt with nobody
watching, through `agent.job` (UI door only): a name, a prompt, an optional system text and model,
on `provider` or else this machine's `agentProvider`, and one of two bounds.

- A **scope**: the vault paths it reads and the paths or `folder/**` it writes, each a path a
  capability may read in no hidden folder (`jobMayRead`: a `.codex/config.toml` copied into the
  run's folder would configure the run). A `background` provider runs it as a background session allowed exactly
  that scope (`Read(./x)`, `Edit`/`Write(./folder/**)`); a `jobs` provider runs it in
  `<userData>/agent-jobs/<id>/`, the readable files copied in at their vault paths. **Such a job is
  bounded by what it writes back, not by what it reads**: Codex's sandbox keeps its writes to the
  scratch folder and the computer's temporary folders but can read the disk. When the turn completed and the process exited 0, Holi
  copies back only the regular files it wrote inside the write scope that are the vault's shared
  content (`isSharedContentPath`: nothing hidden, local, secret, machine state, on the agent
  surface, or an instruction file at any depth: `AGENTS.md`, `CLAUDE.md`, `AGENTS.override.md`, `CLAUDE.local.md`), each checked as a vault path and read with
  no symlink followed, any `app.yaml` last. What it left out the job's message names. More than
  200 files or 20 MB copies nothing and fails. A failure copies nothing. The scratch folder is
  deleted either way. A fenced session (below) copies back the same way at each turn's end. **A
  new folder is never written over**: a `folder/**` in the write scope (Create vault app's
  `<name>.app`) must not be in the vault when the run starts, or it does not start; and a copy
  into it is refused, writing nothing of it, when it holds anything this run did not write there,
  as when sync brought the same app in meanwhile. Each new file is linked into place, which fails when its
  name is taken, so one that arrives after that check is not written over either: the copy stops
  there and says so. A file the run was given or wrote before is written over only while the vault
  still holds exactly that, read again just before.
- **`allow`**: Claude Code permission rules, for a run that works in the vault itself. A `background` provider runs it as `agent.launch` would, with those rules. A
  `jobs` provider runs it in the clone only when every rule is something its sandbox can enforce
  (`vaultSandbox`): a read (`Read`, `Grep`, `Glob`, `LS`, which the sandbox allows anyway), or a
  write tool on a folder (`Edit(tilbud/**)`), never a file, the whole vault, or a folder whose
  name starts with a dot (`.holi/`, `.claude/`) or a home path (`~/…`). Any other rule,
  a command or a web tool, refuses the run with that rule named, never widening it and never
  running it on Claude Code instead. Codex then runs with `-C` the first writable folder,
  `sandbox_workspace_write.writable_roots` the rest (read-only with none), and the prompt says
  where the vault is, since every path in it is the vault's. Nothing is copied: in the vault the writable
  folders are its bound. Codex also lets a run that may write anything write in the computer's
  temporary folders ([ADR 0074](../adr/0074-a-codex-jobs-last-message-is-the-holis-report.md)). Its turns go through the vault's turn bracket, so sync pauses and each
  turn is recorded under the job's id. On macOS and Linux the job waits for that record at most
  five seconds from the end of its program, and finishes the same way when it is late or fails. On
  Windows it finishes the same way when the record fails, but waits for it without a limit. A
  Claude-specific `model` is not passed to another agent.

**Bounded replies for plugin callers.** `agent.job` also accepts Claude Code with
`tools: 'none'` and an empty read/write scope. This is a separate `claude --print`
job, not a background conversation or a terminal, with tools disabled and no
permission bypass. Other scoped Claude work still uses its background sessions.
A Pi run Holi starts is named `r` and twelve hex digits. Pi's `agent.launch` supports `tools: 'none'` for an RPC run. Google uses these
paths, or Codex's empty-scope job, for [mail classification](google.md#personal-mail-labels).

After a successful Pi background turn, Holi waits up to five seconds for its history
entry, even if Pi stays open for more messages. A late or failed entry goes in the
log. It does not discard the answer, fail the run or prevent leaving the vault.
A follow-up can start while the earlier entry is still pending (see **Turn review**).

`agent.reply` is a UI-door read of `{ output: string | null }` for a known job or
Pi run in the current vault. Output is the final successful assistant reply, at
most 64 KB, not terminal text or a transcript. It is unavailable while running or
after failure/abort; a new turn clears the previous reply. Holi reads the reply from
the final successful turn of the initial continuous chain, including queued follow-ups.
A failed or empty final turn leaves no report, even if an earlier turn replied. Once
the chain ends, later independent turns cannot replace its result. Holi's initial-chain read also carries that chain's frozen
outcome and failure reason; Holi sanitizes those before saving. Ordinary reads still
return the latest reply. Empty or oversized job replies return null. An unknown run
is refused. Callers must bound their own waiting, validate the reply and stop runs they
own; this capability neither grants
permission nor guarantees an application's response schema.

**Unattended Codex jobs can read the whole computer.** Their sandbox bounds what they write,
not what they read: a job can read any file on this computer that the person can and write what
it read into the vault's synced folders, which are pushed like any edit. A note from someone
untrusted, in a folder it reads, can make it publish private data to everyone the vault syncs
with. Settings → General → Agents says so beside Codex, as it warns about Pi's unsandboxed
background runs. There is no separate per-vault permission for Codex jobs: Ask AI runs on the selected agent. Give a Codex job only the writable folders it needs. A watched session (Create vault app's fenced one) uses Codex's own approval
prompts.

Codex's job is `codex exec --json --skip-git-repo-check -C <folder> --sandbox workspace-write`
with `approval_policy="never"`, no network and web search off, on a Codex folder of the job's own
(below), so the person's MCP servers, plugins and skills cannot hand an unattended run tools outside
the sandbox: a step its sandbox refuses fails rather than waiting on nobody, and Codex's own
permission model is not bypassed. Holi reads
its JSONL events (thread, turn completed with its token usage, turn failed, error). When a turn's
process exits, what it left running in its process group is killed, before anything is copied
back or the next turn starts. A failure says why: the turn's own reason, else the last line Codex
printed. A job is a session in the one list, named `j` and twelve hex digits, working while a turn
runs or its writes are copied back, then idle for ten minutes with its `outcome` (`completed` or
`failed`, as a Pi run's), why it failed as its `error`, what a completed one left out as its
`message`, and its `usage.total` (input and output tokens, summed over its turns, the field a Pi
run reports too) when Codex reported them: a count,
never a share of a context window, shown beside the model on its row. It has no terminal, so
Open, Restart and Duplicate are refused in words. **A message** (`agent.message`) to a job in the
vault is its next turn on the same thread, `codex exec <options> resume -- <thread> <prompt>`
with the same sandbox, every option before `resume` as `codex exec`'s usage line has it (`-C` and
`--sandbox` are options of `codex exec`, not of `resume`; the thread is only ever a UUID): queued while a turn runs and sent when it ends (Codex takes nothing mid-turn from Holi),
at once when it is idle. A job in a scratch folder ends with its one turn and takes none. Stop,
leaving the vault and quitting (whose question counts a running job) stop its process group and
drop what was queued (a message while it stops is refused, and no turn starts after), a Stop during the copy back stops it there and the job fails, and a scratch
folder is deleted. Beside the scratch folders is `<id>.pid`, the running turn's pid and the folder
it runs in; one a crash left behind is killed at the next start, when that pid still leads a group
whose command names that folder. Leaving the vault while a job is still getting ready (its
folders made, its files copied in) spawns nothing: the start sees the vault was left and stops
there, and the leave waits for every start under way before it stops the jobs. A fenced session
still starting opens no session the same way. A provider with neither capability is refused,
never run on another agent. It is for a plugin built on the agent, whose run nobody watches, and for a document's Ask AI
write and rewrite on Codex, a job whose scope is the document alone ([editor](editor.md)); what a person
starts and may want to follow is a fenced session (below).

**Codex's own folder for a run.** A `-c mcp_servers={}` override does not clear the servers the
person's `config.toml` names (Codex 0.166.0 still lists them), so a job and a fenced session run
with `CODEX_HOME` set to a folder in their state folder (`<id>.agent/codex-home`, beside the
scratch folders and outside what the run may write, kept across a job's turns so a follow-up finds
its thread; `codex/home.ts`). It holds the person's `auth.json` (read through a symlink) and a
`config.toml` of their model and provider keys alone (`model`, `model_provider`, `model_providers`,
the reasoning and verbosity keys, the forced login keys) with `cli_auth_credentials_store =
"file"`; their MCP servers, profiles, plugins, skills, hooks, trusted projects and global
`AGENTS.md` are dropped. The run's folder, the folder that holds it and the vault are written in
as untrusted projects: Codex otherwise trusts the folder it runs in by itself (keyed by its git
root, else the folder) and loads that project's `.codex/config.toml`, whose MCP servers it would
start outside the sandbox. With no `auth.json` and no API key in the environment (Codex may keep the
sign-in in the keychain, tied to its folder's path) the run does not start and says how to sign in
so it can. Once a turn's process exits, a sign-in Codex refreshed there goes back into the
person's `auth.json`, but only while theirs is still the one handed over.

**Fenced sessions** (`host/fenced.ts`) are the watched counterpart, through `agent.scoped` (UI
door only), with the same parameters as `agent.job` (and a terminal's size): a session in the one
list whose first turn is the prompt, which opens in its terminal, where the person watches it,
answers its approvals and adds to it. A `background` provider runs it as a background session
allowed exactly the scope, as a job, but in Claude Code's own permission mode, asking before it
writes what steers agents ([ADR 0085](../adr/0085-a-background-run-asks-before-it-writes-what-steers-agents.md)).
A `fenced` provider runs it as a session Holi runs, but in
`<userData>/agent-fenced/<id>/`, the readable files copied in at their vault paths, with no Holi
commands on its `PATH` and the system text put before the prompt. Codex's is its TUI with
`-C <scratch> --sandbox workspace-write`, `approval_policy="on-request"` (its interactive
approvals, asked in its terminal, whatever `config.toml` says), no network and web search off, on
a Codex folder of its own with no MCP servers (above). Pi's is its TUI with the folder as its cwd
and nothing else: no sandbox holds it there, so it keeps the person's own permissions and can read
and write past the folder, as its background runs can; only what it wrote inside the folder and
the write scope comes back. Holi is customizable this way on purpose, and asks nothing first. As each turn ends (`notify`, or the terminal going quiet) and once more when its
process exits, what it wrote is copied back by the jobs' copy (the write scope, the vault's shared
content, no symlink followed, `app.yaml` last, the same caps, never over a new folder something
else made). A file it was given or wrote at an earlier turn is written again only when it changed
it since, and then only while the vault still holds what it was given or wrote: a file someone
edited or deleted meanwhile refuses the copy, and nothing of that turn is written. A job's one
copy back holds to the same for the files it was given. A copy that fails puts the session's row
in `outcome: failed` with why as its `error` (the document's pill shows it), and what one left out
is its `message`, until the next copy. All this happens before the turn's bracket closes so the turn review shows it. The folder is deleted when the process exits, and every folder when the
agent leaves the vault or starts. A provider with neither is refused, never run on another agent:
Pi has no `jobs`, so a job asked of Pi is refused. The document menu's and the file tree's **Create vault app** ([editor](editor.md)) is its caller.

**Which agent a new session runs.** **Make default** in Settings → General → Agents
writes `agentProvider` to the selected layer: `app.local.yaml` for this machine or
`app.yaml` for the vault. The machine’s choice takes precedence over the vault’s.
If neither names an agent, Holi uses Claude Code.
The Sessions + menu refreshes availability and lets you pick another agent for one
session. `agent.start`, `agent.job`, `agent.scoped` and an `agent.send` to a new
session with no agent named run on that default, which main reads from the vault's settings at the
call; a default changed after that reading is for the next start. The renderer names an agent only
when a person picked one (the + menu): New session, a document's session, an Ask sent to a new
session, New app, Create vault app, the skills update, Google's mail actions and Start another
session name none. What the window last read is for what it shows beforehand, such as the order of
the + menu; the session's own row says which agent it runs on, and `agent.scoped` answers it for
the run's pill. A document's Ask AI is the exception: what it asks for differs by agent, so it
asks main for the default as it starts (`agent.default`) and names that agent.

**A default Holi cannot read starts nothing**
([ADR 0089](../adr/0089-an-unreadable-choice-of-agent-starts-none.md)). Every reader in main asks
`readDefaultAgent` (`main/vault/default-agent.ts`), which refuses with one sentence naming the file
when `app.local.yaml` cannot be read or its `agentProvider` is not an agent's id, and likewise for
`app.yaml` when this machine names no agent. The Agents card shows the same sentence and marks no
agent as the default. An agent picked in the + menu still starts. Meanwhile automations and Holis
show the sentence and do not run, and approvals are kept as they are; an approved automation can be
turned off. A community plugin's agent access is off but kept, unless the plugin is turned off,
removed or changed ([community plugins](community-plugins.md#delegating-agent-runs)). A file that is
missing, or names no agent (a blank `agentProvider:` too), is no fault.

A Pi terminal or RPC run is given the vault's `.claude/skills/` with `--skill`, except a run with no tools and a fenced session ([agent config](agent-config.md)). Pi's runs use the person's
normal filesystem permissions, without a sandbox or per-tool approval prompts; their configured
`allow` rules are not enforced. A Pi terminal session asks the person before a
`holi google` call that reaches someone, and before any `holi google api` write, each time, through an extension Holi passes at
launch. A yes is a number the question shows, so text typed as it opens is a no
([ADR 0084](../adr/0084-pi-asks-through-holis-extension.md)). A run has nobody to ask: main refuses
it there, so mail stays a draft for the person
([ADR 0083](../adr/0083-an-agents-send-waits-for-the-question.md)). A caller that needs a Pi run held to less starts it with `tools: 'none'`
(`agent.launch`): Pi's `--no-tools`, with no extensions, skills, prompt templates, context files, MCP
servers or project settings (`NO_TOOLS` in `pi/rpc.ts`), so it can only answer; `keep` keeps it
between turns until it is stopped, and `agent.reply` reads its last turn's answer. A meeting's
scribe is the one caller ([meetings](meetings.md)). A
default that names an agent this machine no longer has (a harness removed) is said in Settings, and
the Sessions + then opens its menu and asks which agent; nothing is started on another agent in its
place, and `agent.start`, `agent.job`, `agent.scoped` and a new session from `agent.send` refuse it
in words.

## Harnesses

The agents are one re-readable registry (`agent/main/harness/`), kept on this machine in
`<userData>/agent-harnesses.json` (`{ version: 1, harnesses: [...] }`): which CLIs are installed
is the machine's, so nothing of it syncs. Each **harness** is an id (a slug, `[a-z][a-z0-9-]{1,31}`,
which is what `agentProvider` holds), a name, and what Holi runs:

| Field         | What it is                                                                               |
| ------------- | ---------------------------------------------------------------------------------------- |
| `command`     | `bin` (a bare name looked up on `PATH`, or a full path) and `args`, every time it starts |
| `prompt.args` | how it starts on a first message, one argument exactly `{prompt}`                        |
| `resume.pick` | the CLI's own picker of earlier conversations (Resume in the + menu)                     |
| `resume.byId` | one conversation by its id, one argument exactly `{id}` (History's reopen)               |
| `env`         | variables to add; never `PATH`, `HOLI_*` or the bridge's                                 |
| `test`        | what Test runs, `--version` when absent                                                  |
| `integration` | `claude`, `codex` or `pi`: a built-in agent's own                                        |

**The three built-in agents are presets.** They are listed whether or not the file names them, and
editing one writes its entry: its name and which program runs (a preset that still names `claude`,
`codex` or `pi` keeps its own lookup, `HOLI_<AGENT>_BIN` included, which Test and Not found use too).
Codex's also takes arguments, put before the ones it gets from Holi in its terminal only, and an
environment, which reaches its terminals and its jobs alike: a person set it on purpose (a
`CODEX_HOME` it sets is the person's Codex folder a job's copies come from). Pi's program and
environment reach every Pi process, its terminals and its RPC runs (including Ask AI)
alike, through one definition (`piCommand`); its arguments reach its terminals only, since an RPC
run's arguments are its mode, and the form says so. Claude Code's takes
neither: its sessions run in its background supervisor, which reads nothing of the preset, and a
terminal given them would differ from the session it shows, so the form leaves both out and the
record refuses them. Everything else stays its integration's: how it starts, resumes, reports
turns, and its jobs' arguments, which are their sandbox. Put back as Holi has it, a preset is no
entry at all.

**A file Holi cannot read is never taken for an empty one.** One that is not JSON, not
`{ version, harnesses }` or of a version this Holi does not know is unreadable: the built-in agents
run as Holi ships them, nothing is written over it, and the Agents card says why, with Retry and
**Reset** (`agent.harnessReset`), which keeps the file as `agent-harnesses.json.bad` before
starting it over. An entry that does not read as a harness is left out and counted, and the card
says how many; the next write keeps the file as `.bad` first, then drops them.

**A harness a person adds is a basic terminal agent**: the core alone, a session Holi runs in a PTY
of its own with the vault as cwd. It starts on a message only with `prompt`, offers Resume only
with `resume.pick`, and reopens from History only with `resume.byId` and a conversation id it was
told; anything else it was not given is refused in words (`AgentProvider.refuses`), never run some
other way. It has no `background` and no `jobs`, so Create vault app refuses
it with the reason (`AgentProvider.unattended`), never falling back to Claude Code. Making one the
default asks first, with that reason. `agent.providers` says what each agent can do
(`resumePicker` among it), so the UI offers only that. Its mark is a generic terminal.

**The execution boundary.** A command is argv handed to node-pty, never a shell string: the program
must be a bare name (`[A-Za-z0-9][A-Za-z0-9._+-]*`) or a full path, and one that reads as a command
line (`aider --yes`) is refused with what to do; each argument is one line in the form;
placeholders fill a whole argument and nothing else, so a prompt that holds a `;` is one argument.
One that starts with `-` is refused, in words, unless a `--` argument comes before `{prompt}`:
the CLI would read it as an option, and the form's placeholder shows `--` above `{prompt}`. The program must resolve to an executable file on disk, or its terminal says
how to fix it (`notInstalled`). Its environment is Holi's agent environment plus `env`, which may
not move `PATH` (Holi's bin folder goes first), Holi's own variables or the bridge's. Editing
harnesses is the UI door only (`agent.harnesses`, `agent.harnessSave`, `agent.harnessRemove`,
`agent.harnessReset`, `agent.harnessTest`): an agent session or an app that could add one would run any program it liked,
outside every permission prompt.

**Turn signals.** Every session Holi runs is read off its terminal (above). A session of a harness
a person added can also report through **`holi-signal`**, which Holi writes into its bin
folder, first on every session's `PATH`: Codex's notify hook made general, for a person to wire
into their CLI's own hooks. `holi-signal turn-end [--conversation <uuid>]` ends the turn (and
names the conversation, which makes the session reopenable when `resume.byId` is set);
`holi-signal status [--context <percent>] [--model <name>]` fills its row's context meter and
model. It posts its arguments, form-encoded by curl, to the bridge's `/agent/signal`, keyed by
`HOLI_AGENT_SESSION`; it is quiet, bounded and a no-op outside a Holi session or with Holi closed.
A signal from a built-in agent's session is ignored: those report through their own hooks.

**Settings → General → Agents** lists every agent: its name, its command line as text to read, Not
found when the program is not on this machine, Default or **Make default**, **Test** (the `test`
arguments in the vault, in a process group of its own that is stopped, TERM then KILL, after five
seconds or once it printed 256 KB, each said apart; its output shown) and a menu with Edit and Remove
(Put back Holi's settings for an edited preset). **Add agent** opens the same form. An edit reaches
the next session at once: main tells the renderer (`providers`) and the + menu asks again.

## How it works

The Files sidebar’s **+** menu offers **New agent session** alongside file
creation. It uses the same session action and default provider as the New tab
screen, without attaching the selected file or folder as context. The item
appears only while a running agent exposes session creation.

**Claude Code's sessions are its supervisor's.** Holi never runs a Claude Code conversation in a
PTY of its own, except the terminal that signs it in (Providers, above). It asks Claude Code for one (`claude --bg [--name] [prompt]`, `--resume <id> --fork-session` for a copy), or the
person starts one in the agent list. A session is keyed by its **job id** everywhere: capabilities, the turn
bracket, turn records. The id survives `/clear`, which changes the conversation's `sessionId`.

**One way to run `claude`.** `plugins/agent/main/claude/cli.ts` runs every command Holi issues for a vault in the vault
clone, on its config directory, with one environment. The supervisor takes its environment from
whichever `claude` process started it and hands it to every session, so every call carrying Holi's
bin directory first on `PATH` is what keeps `holi` resolvable in all of them.

**Hooks need a `node`, and a Dock-launched Holi has none on its `PATH`.** Every seeded hook is
`node "<script>"`, and an app opened from the Dock or Finder has launchd's `PATH`
(`/usr/bin:/bin:/usr/sbin:/sbin`). Left like that the hooks could not start. The
agent's `PATH` is therefore Holi's bin directory, the inherited `PATH`, the login shell's `PATH`
(read once at launch with `$SHELL -ilc`, as a terminal would see it, so `gh`, an nvm `node` or
`claude` are found by name), the usual tool directories for when that read fails (`toolPath`:
Homebrew's, `~/.local/bin` and so on), and last Holi's own `node` (`bin/fallback/node`,
written at every launch: the app's executable run with `ELECTRON_RUN_AS_NODE`). A `node` the machine
has is always found first. Holi's terminal tabs end their `PATH` with the same folder, and in zsh and bash on macOS and
Linux it stays last after the person's shell files have run. The supervisor keeps the environment of the process that started it, so an
already running one picks this up only after it has exited (it does when idle).

**On Windows the same lookup and launch run under Windows' own names.** None of it changes what
macOS and Linux do: in main, every difference is `process.platform === 'win32'` or an injected
`platform`, so the tests run both branches anywhere. The renderer has no platform, so it reads a
path's own shape instead: a drive letter or UNC share in a dropped path (`tree-paths.ts`), a drive
in the vault's root (`terminal-links.ts`), and the user agent for a file URL's device namespaces
(`terminal-link-activation.ts`).

- _Finding a program_ (`main/bin.ts`). `PATH` is read under whatever key the environment has (an
  Explorer or Start-menu launch has `Path`, not `PATH`) and joined with `;`. There is no login shell
  to ask, so the inherited `PATH` is followed by Windows' install folders (`%USERPROFILE%\.local\bin`,
  `%APPDATA%\npm`, Volta, Bun, Scoop, `%ProgramFiles%\nodejs`). A bare name gets each runnable
  `PATHEXT` extension in turn, `.exe` first and `.cmd` and `.bat` after; the extensionless sh shim npm
  writes beside a `.cmd` is never taken, since Windows calls it executable and cannot run it. A
  `HOLI_*_BIN` override and a harness's program must end in one of those extensions, and a harness
  may name a full path as `C:\…` or a `\\server\…` share as well as `/…`.
- _One `PATH` key_ (`withPath`). Every environment Holi builds for a child (the agent's, the panel
  shell's, a community plugin's) is written under the key the copy already has. A second `PATH` beside
  `Path` is read by `child_process` and not by node-pty, so the two would disagree.
- _Starting it_ (`main/launch.ts`). Node refuses to start a `.cmd` (npm's launcher for every agent
  installed with `npm install -g`), so `execFile`, `spawn` and node-pty run it through
  `cmd.exe /d /s /c "<file> <args>"`, with each argument quoted for the program and `^`-escaped for
  `cmd.exe`. A line break cannot cross `cmd.exe`, so it becomes a space in a `.cmd`'s arguments; an
  `.exe` (the Claude Code installer's `claude.exe`) carries one untouched. `cmd.exe` also refuses a
  command line over 8191 characters, so a prompt of several kilobytes does not reach a `.cmd` agent
  (Codex, and an npm-installed Claude Code or Pi); an `.exe` has no such limit. `spawnProgram` turns a
  start that throws into the `error` event its callers already handle. Background starts pass
  `windowsHide`, and `detached` is dropped: a detached child has no console, so the console program
  behind a `.cmd` would open a window of its own.
- _Stopping it_ (`main/process-group.ts`). There are no process groups or signals. A live child Holi
  started is the root of a tree, and `killTree` stops the tree with `taskkill /PID <pid> /T /F`; a
  negative pid is never used. Windows has no gentle stop for a console program, so the first signal is
  already the forced one and the TERM-then-KILL grace has nothing to wait for. node-pty's own `kill()`
  is called without a signal, which it refuses on Windows. A child that has exited is not stopped by
  pid: its pid may already be another program's, and a Windows tree cannot be found from a dead root,
  so what a job started and left running after its process exited outlives it, and the guarantee
  that nothing changes a job's folder while it is copied back holds on Windows only for the job's own
  process.
- _The message_. A missing agent says how to install it for the OS: Claude Code's
  `irm https://claude.ai/install.ps1 | iex` or `npm install -g @anthropic-ai/claude-code`, Codex's
  `npm install -g @openai/codex`.

**Terminals are windows.** A Holi terminal is a PTY running `claude agents` (the list) or
`claude attach <id>` (one session), with a headless-xterm `TerminalMirror` as its record. Closing
one detaches: the session keeps running. Its tab is labelled in Holi's names, so tab and row
agree: the live session its terminal title names (Claude Code titles an attached session by its
name), "Agents" for the list, and "New session" for an unnamed session, whose title is generic. What a
terminal shows can change under it (`←` in an attached session goes back to the list, and Enter
there attaches any session), so a terminal is never taken to be a session. When its client exits
(a detach, `/exit`, its session stopped) the tab closes. An agent tab is the surface `agent`, kept mounted,
with the terminal id as its id. The agent is `agent` (`src/plugins/agent/`), a part of Holi
written to the plugin contract and built in, so no vault turns it off
([architecture](../architecture.md), Plugins), and its renderer side (`renderer/index.tsx`) registers its tab (with `tabs`, so the strip,
the palette and the recents read each terminal's label and status dot), its nav item (which runs
`agent.show`), its commands (`agent.show` on ⌘J, `agent.new`), its rows and turn review, the
palette's session rows, the leave question, and the agent service every "Ask" goes through
(`useAgentService`). Its main side starts with the vault and attaches to it (`activate`), and its disposer stops the vault's sessions and terminals. The
renderer reaches it through the `agent.*` capabilities (sessions, terminals, open, start, send,
message, stop, respawn, duplicate, attach, detach, and the turn review's turns, turnFiles, turnDiff and
revert, which deletes a file the turn created rather than leaving it empty). Main tells it the session and terminal lists and each terminal's bytes as the events
`sessions`, `terminals`, `pty-data` and `pty-exit`; keystrokes and resizes go back as the events
`pty-write` and `pty-resize`, which keep their order. A terminal's bytes go straight to its xterm
(`renderer/lib/session-terminals.ts`), never through an atom. A stale `agent: false` an older Holi
wrote into `plugins.yaml` is ignored, and dropped at the file's next write.

**Other plugins drive the agent through it, never around it.** The agent knows nothing of a
plugin that requires it ([architecture](../architecture.md), Plugins); it offers general
capabilities any such plugin calls, from its renderer or, through `ctx.call`, from its main side:
`agent.launch` (a background session whose first turn is a prompt, with no terminal, and
optionally its model, `allow` rules as `--allowedTools`, `deny` rules as `--disallowedTools`, an
appended system prompt, an MCP config and a per-send
[report credential](../adr/0100-a-job-id-is-not-report-authority.md); the UI door
alone; on Claude Code it selects default
permission mode and adds ask rules for file tools writing what steers agents. Existing allowances
still apply to other actions. `permissions: 'guarded'` adds only the ask rules and `'unguarded'`
sets neither, [ADR 0085](../adr/0085-a-background-run-asks-before-it-writes-what-steers-agents.md)),
`agent.job` (a prompt run unwatched on any provider that can, within a scope or under `allow`;
Jobs above),
`agent.scoped` (the same, as a session the person can watch; Fenced sessions above),
`agent.providers` (the agents a session can run, and which are installed),
`agent.vaultRun` (what the run a Holi or an automation is started as on an agent can do: whether
it can run a `holi` command, what happens to an action its rules do not allow, and how it reports;
nothing for an agent that starts no such run;
[ADR 0061](../adr/0061-a-run-is-told-only-the-commands-its-agent-reaches.md),
[ADR 0074](../adr/0074-a-codex-jobs-last-message-is-the-holis-report.md)),
and the session verbs.
The turn bracket's outside driver is the agent's own
sessions Holi runs: the listing never names their ids, so its reconcile forgets only the turns of
its own sessions.

**Where you meet it.** ⌘J and the nav menu's agent item focus a terminal showing the list, or
open one. Which terminal shows it is read from its title, since `←` and Enter move a terminal
between the list and a session. An agent tab's **Open overview** always opens a new one. The agent
item is green while any session is live.

The shared [sidebar](sidebar.md) keeps **Sessions** below Files. Its heading has
icon-only **Inbox**, **History**, **Memory** ([agent-memory](agent-memory.md)) and **+**
(⌘N) controls, with tooltips and accessible names. Each optional control respects its
vault setting; the heading wraps when space is short. Inbox shows a positive count of
what needs you: sessions waiting on a permission prompt or question, and what ready
plugins add there. Empty, it explains what lands there and offers a new session. Inbox
is never the home: a tab with nothing selected says no session is open and offers one.

**Sessions are the open ones, as tabs are open documents; History is every one.** The rows are
the agent's live sessions, of every provider; the background sessions the listing still has but
whose process is gone (`agent.history`, pushed as `history`), idle, which opening brings back with
`claude respawn`; and the rows plugins add through their slot's
`sessions`. A session the person starts is open from the
moment it starts until they close it, with the × that shows on its card's hover or the menu's
**Close session**. Closing stops what it runs, deliberately: through its slot's `close` when a
plugin owns the row, and a live session with Stop. It is not the tab's ×:
closing a tab leaves the session open by default; closing a session also closes its matching tab, active or
in the background, without closing other tabs or split members. Opening any row,
from History, the command menu or the Inbox, puts it back. Which rows are open is this machine's
(`holi.agents.sessions.open`), counted from when it started keeping track, so conversations from
before then wait in History. Sessions has no day groups: what needs you, what is pinned, then the
most recent. **History**, in the main view, has every row by day (Needs you, Pinned, Today,
Yesterday, Earlier) under its search field and filter menu. **⌘J** (the mode's `overview`)
brings History forward with that field focused, as the place to pick up or start work: typing
narrows the rows, ↓ goes into them (↑ from the first comes back), Enter on a card opens it, and
Enter in the field opens the one conversation a search leaves, or else starts a session in the default
agent with what was typed as its first prompt (the empty search says so). A plugin's row that is an agent session (its job id)
and the live session with that id are one row: the session gives it its state and model, the
plugin its title and who ran it. A card is two lines: the title, in full on hover, with the age on
the right; then, quieter, the agent's mark (as on its tab and in the + menu), the model and where it ran. The vault is left out, since every card is in
the open one. The title is the card's only line in the foreground, and History's day groups sit
dimmer than its cards. A card selects what it stands for
(`agentsSelectionAtom`) or opens the session it is, brought back first when it has finished.
**+**, ⌘N and the empty state start a session in the default agent at once (New sessions,
below). Any session opened from its card shows in its terminal, where its prompts are answered.
Search reads the title, who ran it, the place and the
model; the filter keeps states, who started it, and archived rows
on request. Arrow keys, Home and End move between cards; Enter opens one.

**A card's menu**, after MonoCode's, is the same list on right-click and on the ⋯ that shows on
hover and focus, and it offers only what something backs. The row's owner backs **Pin to top** /
**Unpin**, **Rename** (a field in the row: Enter saves, Escape cancels, leaving it saves; F2 opens
it too), **Archive** / **Unarchive** and **Delete…**, through its slot's `pin`, `rename`, `archive`
and `remove`; a live session the agent lists itself backs none, so its card offers none. **Mark as read** / **Mark as unread** is this machine's read state
(`holi.agents.sessions.seen`): an unread mark is done until the row is opened. **Copy session ID**
copies Claude Code's id for it, a conversation's (what `--resume` takes) or a run's job id.
**Open in terminal** opens it in an agent tab of the Vault mode: a live background run with
`claude attach`, or a conversation by its id as a copy (`claude --resume <id> --fork-session`). Sessions empty says **No active sessions** and offers a new
session and History. Any session
offers **Review last turn**, the turn review on what its last turn changed. A live session keeps
**Stop session**, and a background one **Restart** and **Duplicate** too: an agent Holi runs
itself has neither, so its rows don't offer them. An open card's menu
offers **Close session**, in History too. Delete asks first in an
alert naming the session, and says what stays. Pinned rows sit under what needs you, in Sessions
and in History's **Pinned** group above the days.

**Each card's state is said in words and a glyph, never colour alone**, and it takes the age's
place as MonoCode's does:

- **Needs you**: a permission prompt or a question waits (Claude Code's own state, or a
  notification from a session Holi runs). A warning badge
  whose tooltip says what it waits on, a dashed card, and pinned in a **Needs you** group above
  the rest.
- **Working**: a turn is in flight. The house spinner, still under reduced motion, and "Working".
- **Done**: a turn ended after the row was last opened. A success-coloured check before the age,
  until the row is opened; a turn that ends on the open row shows it too, until you leave the row
  (unless you marked it unread). A run's end is recorded with it; a live session's is noted when this window sees it stop working (MonoCode's unseen-finished rule).
  When each row was last opened is this machine's (`holi.agents.sessions.seen`), and a turn that
  ended before it began keeping track is not news.

The rest are grouped, after the pinned ones, by the day of their last activity: Today, Yesterday,
Earlier. The model
comes from the session's status line (`model.display_name`), the start time from the listing's
`startedAt`. A session that needs you is a steady amber dot elsewhere too, never a
breathing one, since waiting is a state and not work. A stopped session that no plugin lists is
not in the view: it is in the agent list, where opening it picks it up again. The mode toggle
counts what needs you and what works, sessions and what other plugins add, from either
mode.

**The session view.** A session opened in the Agents mode is its terminal, in a window of the
view's own (`agents/agents-view.tsx`): a background session's is a `claude attach` that closes
with the view, a session Holi runs is shown in its own terminal, which stays. **The terminal is the
whole view**, with nothing drawn over or beside it: the agent's own TUI is the interface, and its
name, state and model are on the sidebar row and the tab, its Stop, Restart and Review last turn
in the row's menu.
A vault path in the output is a link that opens the file in a
pane, and only a path the vault has is one (`renderer/lib/terminal-links.ts`). For a clone on a
drive, Windows paths read too: either slash, a drive letter in either case, Git Bash's `/c/…`; one
on another drive, or in a sibling folder of the clone, names no file of the vault.

**New sessions start at once, in their terminal.** The Sessions **+**, ⌘N, the tab strip's + and
⌘T on the Agents side and the command menu's **New session** start one in this machine's default
agent, waiting for the first message, and bring its tab forward (the mode's `newSession`). There
is no page in between: the terminal is where the first message goes. Hovering the Sessions + (or
↓ on it) opens a menu of the other ways in (`sessions/new-session-button.tsx`): a session in each
agent, one not on this machine listed but off, and **Resume a … conversation** for an agent Holi
runs itself. A start that fails says why in a toast. The command menu's **Ask the agent** and an
app card's **Ask about this app** and a document's Ask AI **Start chat** start a session the same
way (the agent's slot `start`), the ask as its first turn and an app named ahead of it by its
folder, or a selected passage quoted with its document's path; with only an app or a passage, its
lines go in unsent for the person to finish. A document's header robot opens its contextual agent
session beside the document; it is offered whichever agent is the default, and when that one is
missing, not installed or takes no document, main refuses and the header says why. Clicking it again closes only that pane, leaving the session running
and its conversation in History.

**Start a session with files as context.** **Start session with this context** (**Start session
with these files** for several) is on a file or folder's row menu in the file tree and a
tab's right-click menu, not the document header's menu. It starts a session the same way and sends its first message
at once, with no further click: the vault paths (a whole tree selection when the row is part of
it; a folder, or a vault app's bundle, marked to look inside), which of them are binary (PDFs,
images, office documents, by `fileKind`) for the agent to extract with its own tools, and an ask
that the agent find out what to do with them and offer an idea or two (`contextLine` in
`renderer/state/session-view.ts`). Holi converts nothing and sends no contents: the agent opens
each path in the clone, under its own permission prompts.

**Stop, restart, duplicate.** A row's **Stop** runs `claude stop <id>`. An idle session stops at
once; one mid-turn or waiting on you asks first. Its context menu adds **Restart** (`claude
respawn`, a fresh process for the same conversation, which re-reads settings and `AGENTS.md`) and
**Duplicate** (a background copy of the conversation, opened in a window of its own). A live
session's own name is Claude Code's: `/rename`, or Ctrl+R in the list. **Start another session** on an agent tab starts
one with no prompt, which waits for yours.

**State is read, not inferred.** Main reads `claude agents --json --all` for the vault's config
directory (`--all` adds the finished sessions, which a plain `--json` leaves out since Claude Code
2.1.319; a Claude Code that refuses the flag is asked without it, which listed them) and keeps the
background rows under the vault root. `needs-you` is `status: waiting`, `working` is
`busy` or `shell`, then the turn bracket; a session started with no prompt reads `state: blocked`
and is idle. The read is triggered by a watch of `<configDir>/sessions/` and `jobs/` (edge triggers,
never parsed), by each turn hook, and by a vault opening. The one timer is a second read about a second
after an `idle` one, because a quiet session makes no watcher edge: a turn ends only when two
consecutive reads say idle. A failed read answers nothing, and the bracket still reports `working`.
A session going into `needs-you` puts one entry in the [agent inbox](agent-inbox.md), and a banner
while Holi is out of sight, which opens it: on the edge into the state, read off this listing.
Banners are at least 30 seconds apart, so several sessions waiting at once show one banner and the
rest only in the inbox.

**Context is the status line's.** `claude agents --json` carries no context figure and `/context`
is interactive, so the reading comes from the documented `statusLine` command: one inline shell
command in the vault's settings, with no script. Claude Code runs it on its own events, a
background session with no client attached included, and hands it JSON on stdin. `jq` (which ships
with macOS) prints the footer, `Opus 5.5 · 42% context`, so it reads the same in any Claude Code.
Inside a Holi background session the command also posts the JSON, detached, to the bridge's
`/statusline` with the vault's token from its `bridge.local.env` and the job id from `$CLAUDE_JOB_DIR`,
answered empty. Main keeps `context_window.used_percentage` per job id on the pushed session list
and drops it when the session stops. A `null` reading (before the first message, after `/clear`)
clears it.

**Asks are pasted, never submitted.** Text from a selection, task, mail thread or PDF comment goes
to a live session the user picks (needs-you sessions are not offered), or to a new one named from
its first line, as a bracketed paste with no Enter into that session's window. A window just opened
holds the paste until its TUI has printed and settled, with a 5 s backstop. **Reconcile, a stuck
push and a skills-update conflict are the exception**: their first turn is the command's
prompt. A first turn goes after `--`, so one that starts with a dash is a prompt and not an option.

**Messages go through the session's inbox.** Every Claude Code session that is not `--bare` binds
an inbox socket for cross-session messaging and exports its path and a per-session token to its
hooks as `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN`, set before
`SessionStart`. On Windows the inbox is a named pipe, `\\.\pipe\<name>`, which main accepts
there and nowhere else (a socket path starts with `/`). `turn-signal.mjs` posts both to the bridge at `SessionStart` (`/session`) and at
each turn's start (`/turn/start`, in the body), and main keeps them per job id, in memory only:
dropped when the session leaves the live listing, when a write to it fails, and when Holi leaves the
vault. Holi never reads Claude Code's own session files for them. `agent.message` (`holi agent
message <session> <text>`) opens the socket, writes the auth line `{"type":"auth","token":…}` and
one user line `{"type":"user","message":{"role":"user","content":…}}`, and closes. An idle session
starts a turn with it; a working one reads it after the tool call in flight, queued behind the turn.
The composer is never touched, so a person typing in a window onto the session keeps their text.
The token makes the message count as the session's own child, so a session that skips permission
prompts delivers it rather than holding it behind a dialog. Claude Code tells the model it came
from another session, not from the person: it approves nothing and changes no configuration. The
write is sent once and never retried. A session with no inbox known, or whose socket is gone, is
refused with the reason. The pre-commit transforms use it: a commit the session made itself tells
it what they rewrote ([vaults-sync](vaults-sync.md)). **The risk**: Claude Code's documentation page describes the socket and
the auth line but not the message line, whose shape comes from Claude Code's own debug log and
was checked live, so a release can change it. The socket answers nothing, so a session whose
`crossSessionInbound` is `refuse` (or `hold`) drops (or sets aside) the message without Holi
knowing. Claude Code rate-limits each sender and queues at most 50 messages. A vault opened
without Holi has no bridge, and the hook does nothing.

**A resumed conversation is told its job folder moved.** A conversation resumed into another job
runs with a new `$CLAUDE_JOB_DIR`, while its scratch files stay in the old one's. At each session
start `turn-signal.mjs` notes the job folder in `.holi/state/jobs.local.json` by the conversation's
id (the 100 latest), and at a `resume` start whose folder differs from the noted one it prints one
line, which Claude Code adds to the agent's context: the new folder, and the old one's path while it
still exists. A conversation with no note, or resumed in the same job, gets nothing.

**Git coexistence.** The seeded `UserPromptSubmit` and `Stop` hooks run `turn-signal.mjs`, which
reads the vault's `bridge.local.env` ([agent-config](agent-config.md)) for the port and the vault's token, and posts
the job id from `$CLAUDE_JOB_DIR`; at a start, also `pid`, the session's `claude` process (`$CLAUDE_PID`, or the hook's parent on
an older CLI); at a Stop, also `pending`, how many background tasks and
session crons its input lists, which is what tells a done session from a paused one. At a Stop it also saves where the turn left the vault, for the
prompt hook's "changed since your last turn" ([agent-config](agent-config.md)), Holi open or not:
the tree of the settle commit, when that Stop emptied the working set and `/turn/end` answers with
it within five seconds, and otherwise the working tree as the hook took it. The vault has one working set: the first turn to start pauses
sync, the last to end resumes it and takes one settle commit (when the resume's own commit is
already running, the settle commit waits for it and takes what it left; with nothing left, that commit
is the settle commit). A session also leaves the set when
its process goes, on two consecutive `idle` readings (escaping a permission prompt fires no `Stop`),
or on a 10 minute cap (below). Whether its process went is the process's own answer, not the listing's:
a working session the listing does not name stays in the set while either pid known for it (from the turn's
start, or from the listing while it named the session) still runs, since the listing can lose
sight of a live session after a resume. With no pid known, as from a hook older than it, the
listing's silence is enough. A reused pid could hold the set past a crash, but only until the cap. Sessions keep running while Holi is closed, so the first read after a vault
opens puts any session already busy into the set.

**Sync runs in rounds while a session waits.** A session that waits for an answer stays in the set
and sync stays paused, since nothing tells Holi of the answer before the allowed tool writes. When
every session in the set has waited for 30 seconds since its newest prompt, Holi commits, pulls and
pushes once under the pause (`syncUnderHold`), and again each minute. Everything goes out, half-done
work too. Before each round Holi reads the listing afresh; a failed reading, or another session
already at work, means no round. A session that starts during a round is recorded from its own start,
and split like the others if the round merges. A `PermissionRequest` hook in the config directory's settings
([agent-config](agent-config.md)) posts each prompt to `/turn/ask`, so a new prompt starts the 30
seconds again. A session already waiting when a vault opens joins the set. After 10 minutes of work
the same rounds begin for a session the listing shows `busy` in a live process, so its later edits
are still recorded. The cap releases a session that Holi has not seen waiting or at work for 10
minutes. An answer, or the end of the last turn, calls a round off: if it is still fetching it
merges nothing, and if it is already committing or merging it finishes before the turn is recorded.
Leaving the vault, the agent waits five seconds for such a round and then gives up on its records:
the turns in it get none of what they did since sync last brought something in. Closing the vault
still waits for a commit the round is making. A turn that has just ended on its `Stop`
hook is waited for. A
conflict met in a round is backed out and shown when the pause ends, with no more rounds until then.
A `git commit` the session asks to run may find that a round has already committed the files. A
subagent that writes while its session waits is inside the turn. Codex jobs and Pi runs never wait
for an answer, and a session of another agent in a terminal gets no rounds
([ADR 0088](../adr/0088-sync-runs-in-rounds-while-a-session-waits.md)).

**Native terminal status.** Sessions Holi runs may report their root program status
through OSC 7501. Holi answers the feature query directly to the PTY and accepts
bounded status reports without treating them as terminal input. `working` and
`blocked` reports remain authoritative through quiet output, keystrokes and completion
hooks; a blocked report makes the session need you, with its bounded message as the
waiting reason. `idle`, `done` and `error` end the turn, while `clear` only removes the
reported status. Generic bells and desktop notifications never imply that input is
needed. Authoritative completion still drives the turn bracket and fenced copy-back.
Status is cleared when its session retires, including retained Pi transcripts. Claude
Code continues to use its listing state for waiting sessions.

**Turn review.** A turn is a commit range, `base` at start to the settle commit, or, for a turn
that ended while another session's was still running, to a tree object of the working tree as it
ended. `.holi/state/turns.local.json` keeps the 50 newest turns, newest first. Parts
of the same turn in a session count together and expire together. Unfinished turns
keep their earlier parts until they finish, even if 50 other turns pass. Older records
without a turn ID count separately. Records are keyed by job id; files and
diffs come from git when shown. A turn that changed nothing is recorded too, since the prompt hook
counts "changed since your last turn" from it when its `Stop` hook has saved no tree for the
conversation yet ([agent-config.md](agent-config.md)), but only the
session's latest such one is kept, beside those that name what sync brought in, and the chip skips it. A chip under a session's window says
`Claude changed N files` and opens a review with per-hunk accept and reject, saved as one new
commit per file. When a sync round brings something in, the turn is recorded in parts, so that a
review or a reject never touches what came from others. **Review last turn** groups the
recorded parts by their shared turn ID. For older records, it matches the incoming
range to the previous part’s end and split time in the same session. A file edited
on both sides of a pull counts once on the chip and appears once per part in the
drawer. Each diff compares only that part’s commits. The later part names the
range that came in (`incoming`), which is how an automation tells such a file from its run's own.
Taking back a whole Holi run goes newest first, a file in one step as long as nothing came in between
its parts. A created file that is already gone counts as deleted. A file that changed since where the
run changed it, or a created one that changed at all, is refused, and the undo stops there: the files
after it stay as the run left them. Trying again passes over what is already back, except where
sync changed the same lines between two parts: that file is refused.
An overlapped turn says so; an unreachable range says its history is gone.
When a job's record is late, the job's next turn takes over its start and its overlapped mark, unless
the record is already being written; if that next turn is dropped, for example because its
program never started, the range is still recorded from the earlier start. After a record that failed, the next turn starts from `HEAD`,
so what autosave has committed by then belongs to no turn. A turn in another session that starts
before a job's turn is recorded, on unsaved changes, is marked overlapped; after a record that
failed, only the first turn to start is
([ADR 0076](../adr/0076-how-its-program-ended-decides-a-jobs-outcome.md)).

**Merge resolver.** Asking the agent to reconcile, in the status bar's sync item, opens the merge in
the vault folder and starts a session whose first turn names the conflicted paths. The agent resolves
and commits the merge in view. It starts through `agent.startOnce`, which answers with the first
session for that merge while it still runs, and starts another only once that one has ended
(`host/one-session.ts`). Main keeps which session it was in `<userData>/agent-started-for.json`, by
vault. A Claude Code session that outlives Holi is therefore found again after a restart; Codex and Pi
sessions end with Holi, so a new one starts. While Claude Code's list cannot be read, nothing starts for
a merge that a Claude Code session was already started for. A first ask does start, and cannot see a
Claude Code session that works beside it. An unrelated session can keep working or
waiting for an answer. If a running turn has edited a conflicting file, the panel
names the file and session. **Open session** shows that session. Ending or stopping
the turn lets the request continue without asking again. See
[vault sync](vaults-sync.md) and [ADR 0109](../adr/0109-concurrent-reconciliation.md).

**Display changes keep sessions running.** Switching the displayed vault or adding another
vault does not stop existing sessions. Stop ends a session explicitly. Removing its vault
or quitting Holi stops that vault’s live sessions and closes their terminals; quit guards
still apply. Closing the runtime deletes its `bridge.local.env`. The conversations stay in the agent list, except a session
Holi started with no prompt that never had a turn: it is `claude rm`'d, since it would sit there
as a nameless row that resumes blank. That is Holi's own record (a turn hook, or the listing
showing it busy, crosses it off), so a session resumed from the list is never removed.

Process-tree ownership and PTY shutdown semantics are captured in [physically owned process lifetimes](../adr/0011-physically-owned-process-lifetimes.md).

## Rules

- Never read session state from a terminal's text. A session Holi runs is read from signals only
  (native program status, or a keystroke's Enter and quiet), and a terminal's title labels and finds a tab,
  never keys a session.
- Never answer an agent's own prompts or add a prompt system: a session's questions are its
  terminal's.
- Key a session by its job id, never by the conversation's `sessionId`, which changes on `/clear`.
- Run every `claude` for a vault through `plugins/agent/main/claude/cli.ts`, so the supervisor's environment is
  always Holi's.
- Probe a pid before signalling it: signal the group only if it still leads its group. A reaped pid
  may already be a stranger's. Holi only ever signals its own terminal clients.
- Only reconcile, a stuck push, a skills update's conflicts and
  Ask the agent submit a turn, each as the first turn of a session of its own.
  Anything else Holi puts in a session is a paste, unsent. Holi cannot see the composer, so
  nothing is ever submitted through a terminal: a message into a running session goes through its
  inbox socket.
- Draw nothing over a session's terminal and add no input of Holi's own: the agent's TUI is the
  session UI.
- Record a turn after the vault resumes, fire-and-forget: a lost record beats a stuck pause.
- A turn revert does not flush open buffers first. Dirty text buffers merge; a dirty rich-text note body currently keeps local edits and may overwrite the external change on save. It is written over
  the text the review showed: a file changed since is merged with what the reviewer kept, and one
  whose change overlaps it is refused with a message in the panel, nothing written.
- Turn-hook and status-line responses are empty: a turn hook's body would be injected into
  Claude's context, and the status line prints its own footer.

## Rejected

- A composer under the terminal that typed into it: it was built and taken out. A second input
  beside the agent's own fought it (two places to type, pastes and Enter landing mid-redraw), and
  the agent's own input already does what it did.
- Holi's own PTY sessions for Claude Code, joined to the listing by pid: a backgrounded
  conversation moves to a process Holi never spawned. A provider without a supervisor is the case
  Holi's own PTY sessions are for.
- A bearer or port in a session's environment: a background session's environment is the
  supervisor's, and the supervisor outlives a Holi restart.
- A conversation UI drawn by Holi, a chat on Claude Code's structured channel: it was built and
  retired. It re-implements each agent's TUI and binds the session UI to one agent's protocol, so
  every other agent would need its own; the terminal is the one surface every agent already has.
- Codex's `hooks` for a turn's start: each must be trusted in its `/hooks` first, a step between
  someone and their first session; `notify` needs none.
- A server-side agent: there is no server.
- A Holi list of Claude Code's past sessions: its agent list is that list. Codex has no list Holi
  can read, so Holi keeps the closed sessions it ran itself.
- A gate before the agent's writes: Claude Code already asks.
- Recording touched paths from `PostToolUse`: misses edits made through `Bash`.
- A worktree per session: edits invisible until merged, `.local.` files absent. Hence the seeded
  `worktree.bgIsolation: "none"`.
- A `Notification` or `PermissionRequest` hook for needs-you: late or partial. The listing's
  `waiting` is what the inbox's needs-you notice reads.
- Reading context use from transcripts or the PTY: Claude Code's files and screen are not an
  interface; its status-line JSON is.
- A three-pane merge editor: resolves positionally, wrong for prose.
- Typing a message into a session's terminal: it lands in the person's input box.
- `claude --bg --resume <id> "prompt"` to add a turn: on a session whose process is alive it forks
  a copy, and only a stopped one continues under its job id.
- Claude Code's channels (an MCP server) for messages: a research preview needing a claude.ai or
  Console login, and not documented for background sessions.

## Code

- `apps/desktop/src/plugins/agent/main/index.ts`: the plugin's main side; `provider.ts`: the line between the host and
  the agents it runs, the core and the capabilities
- `apps/desktop/src/plugins/agent/main/codex/`: Codex as a provider: the command, the `notify` hook and its route,
  and a run's own Codex folder (`home.ts`)
- `apps/desktop/src/plugins/agent/main/host/pty-sessions.ts`, `pty-signals.ts`: the sessions Holi runs itself, and
  their turns read off the terminal
- `apps/desktop/src/plugins/agent/main/host/jobs.ts`: jobs, their scratch folders, events and copy back
- `apps/desktop/src/plugins/agent/main/host/fenced.ts`: fenced sessions, their folders and copies back
- `apps/desktop/src/plugins/agent/main/claude/`: Claude Code as the provider: `cli.ts` (every `claude` command, one
  environment, the binary), `listing.ts` (the listing, state rules, the watch), `routes.ts` (the
  turn, session and status-line routes), `messaging.ts` (the inbox socket writer)
- `apps/desktop/src/plugins/agent/main/host/terminals.ts`, `pty.ts`, `terminal-mirror.ts`: terminals, the PTY and
  kill path
- `apps/desktop/src/plugins/agent/main/host/sessions.ts`: the vault controller
- `apps/desktop/src/plugins/agent/main/host/capabilities.ts`: the `agent.*` capabilities, each verb sent to the
  kind of session its id names
- `apps/desktop/src/main/plugin-api.ts` (`ctx.call`): one plugin's main side calling another's
  capabilities
- `apps/desktop/src/main/bridge/env-file.ts`, `apps/desktop/src/plugins/agent/main/claude/vault/shipped/.claude/hooks/turn-signal.mjs`,
  `apps/desktop/src/plugins/agent/main/claude/seed.ts` (`STATUS_LINE`): how sessions find Holi
- `apps/desktop/src/plugins/agent/main/host/turn-coordinator.ts`, `turn-log.ts`: working set and turn records
- `apps/desktop/src/plugins/agent/renderer/`: rows, terminal (`terminal.css`), turn chip and review; `index.tsx`: the
  plugin's renderer side; `service.ts`: the agent service
- `apps/desktop/src/plugins/agent/renderer/agents/agents-view.tsx`, `sessions/new-session-button.tsx`: the
  session view and the Sessions + with its menu;
  `state/providers.ts`: the agents and the default
- `apps/desktop/src/plugins/agent/renderer/state/sessions.ts`, `send.ts`, `turns.ts`: the lists, what you do, and turn review
- `apps/desktop/src/plugins/agent/renderer/state/session-list.ts`, `sessions/session-list.tsx`: the one session list, its
  states, filter and groups

# Community plugins

A community plugin is a plugin from another repository: a program Holi installs on this machine and
runs as its own process. It can open files in tabs or contribute a sidebar destination, served from a local server.
Prezzi, Syv.ai's slide decks, is the first: a `slides.md` in a vault opens as the live deck, with
its visual editor saving back to the file. The `community` plugin hosts them, and is off by default;
with it off, no community plugin runs, as Obsidian's restricted mode.

## How it works

The plugin boundary and capability rationale is recorded in
[ADR 0013](../adr/0013-plugin-capability-seams.md).

**A plugin is a `holi-plugin.json` in a repository**, at its root for a repository of one plugin:

```json
{
  "id": "prezzi",
  "name": "Prezzi",
  "version": "0.1.0",
  "folder": { "suffix": ".deck", "entry": "slides.md" },
  "setup": ["sh", "scripts/holi-setup.sh"],
  "serve": ["node", "bin/holi-serve.mjs", "{file}", "--port", "{port}"],
  "ignore": ["slides-export.pdf", "node_modules/"]
}
```

`opens` names files by exact name or `*.extension`, never a glob, since the file tree asks it of
every row. `folder` (`{ "suffix": ".deck", "entry": "slides.md" }`) opens folders instead, as a vault
app's `.app` is opened: a folder whose name ends in the suffix and holds the entry is one document
in the tree, named without its suffix, and opens in a tab, with its entry given to the server as
`{file}`. Its row menu opens the entry as text, and Show Files shows what is inside, where the entry
opens in the editor. A manifest gives `opens`, `folder` or both. `setup` and `serve` are argv arrays, never shell strings, filled in with `{file}` (the
file's absolute path), `{vault}` and `{port}`. `serve` must pass `{port}` and listen on the
loopback there. `ignore` lines join the vault's `.gitignore` when the plugin is pinned: what the
server writes beside a file and must not sync. The grammar is `packages/shared/src/community-plugin.ts`.

**Creating a folder document.** Add `create` to `folder` to offer an action in the
Files sidebar’s New menu while the plugin is running:

```json
{
  "folder": {
    "suffix": ".deck",
    "entry": "slides.md",
    "create": { "label": "New presentation", "template": "templates/default.md" }
  }
}
```

Choose a visible entry name (no leading dot) and a one-line label (up to 80
characters). Only the plugin that would open the new item offers the action.
Ship the template inside the plugin or
have setup write it there. It must be a regular UTF-8 file of at most 1 MiB, not a
link. Holi copies its text into the new entry, without substituting values or
running another command. The first free name wins: `Untitled.deck`, then
`Untitled (2).deck` and so on. The document opens with its name selected in the
[tree](file-tree.md). See [ADR 0110](../adr/0110-community-folder-creation.md).

**Several plugins in one repository.** A repository without a root manifest can hold several, each in
a top-level folder named after its id (`notes/holi-plugin.json` says `"id": "notes"`; a folder whose
manifest names another id is refused), so a contributor keeps their plugins together. The folder is the plugin: its `apps`, `skills`, `bin`, `setup` and `serve` are
relative to it, it is the commands' working directory and what `holi community path` prints, and a
link out of it, to a sibling plugin too, is refused.

**A release is a tag** whose manifest says that version: `v<version>` for a root plugin,
`<id>-v<version>` for one in a folder (`notes-v0.2.0`), so each plugin in a repository is released
and updated on its own. Installing clones the whole repository at that tag with system git and the
person's GitHub token, as a vault is cloned, so a private plugin repository installs for whoever can
read it.

**Finding one.** A plugin's repository carries the GitHub topic `holi-plugin`, which is what makes it
findable. The settings field searches GitHub's repositories with that topic as you type (by name, or
within `owner/`), anyone's and the private ones the person can read, and reads each hit for its
root manifest or else its top-level folders' (at most 20), then each plugin's newest release: one row
per plugin, an installable one showing its name and version, anything else why it cannot be
installed (no release yet, an invalid manifest), wrapped in full rather than cut off, since it is the reason. An exact `owner/repo` is read even when search
does not find it, so a plugin without the topic still installs by name. A local folder, used in
place, is for developing a plugin.

**Code lives on the machine, the pin in the vault.** An install is `userData/plugins/<id>/<commit>/`,
the repository with the plugin in its folder there, one per id, listed in `userData/plugins/installed.json`. A vault that uses a plugin commits its pin,
`.holi/plugins/<id>/manifest.json` (the manifest plus `repo`, `path`, which is `''` for a root
plugin or its folder, and `commit`), and turns it on with
`plugins: { community: true, <id>: true }` in `.holi/settings/plugins.yaml`, beside the first-party plugins. A folder
install is never pinned.

**Adding a plugin from settings uses it in the open vault.** Settings is always inside a vault, so
a release added there under "Add a plugin" is pinned and turned on in that vault once it is allowed
and set up, as its switch would. One the vault already has on stays as the vault has it. A folder
added with "Use a folder" is only installed; its switch turns it on.

**Vault apps.** A manifest's `apps` names folders in the plugin, each a vault app (`Notes.app`
with its `index.html` and `app.yaml`). Each is copied to the vault's root once: when the vault
turns the plugin on, when setup finishes in a vault that runs it, and when a vault that runs it
opens. From then on it is the vault's and is never overwritten, since an app keeps its records
inside it; a `.local.app` never syncs, so each machine that runs the plugin gets its own. The app
runs on the [vault apps](vault-apps.md) runtime with its consent rules, not as a process, so a
plugin that only ships apps and skills has no `serve`, which is required only for a plugin that
opens files or folders.

**Skills for the vault's agent.** A manifest's `skills` names folders in the plugin, each a Claude
Code skill (`SKILL.md` and what it references). Turning the plugin on in a vault copies each to
`.claude/skills/<folder name>/` (with the pin for a release, as it is for a folder install), and a
newer pin writes them again. Links inside a skill folder are followed when they stay inside the
plugin's folder, so it can share references with its own skills, and refused when they leave it.
Where git checks a link out as a small file holding its path (Windows by default, or
`core.symlinks=false`), a release's links are still followed, read against the release's own git
objects ([ADR 0039](../adr/0039-release-link-placeholders.md)); a folder install's are not
yet, and reach the vault as those small files. `holi community path <id>` prints a running plugin's folder on this machine, so a skill can
run the plugin's own tools; it only reads, so it is allowed without asking.

**Commands for the vault's agent.** A manifest's `bin` maps command names to executable files in
the plugin (`{"dashctl": "bin/dashctl"}`), so a skill can say "run `dashctl`" rather than spell out
where the plugin lives. While the plugin runs in a vault, each is linked into
`.holi/state/commands.local.d/`, and the agent's `PATH` ends with that folder: last, after the
machine's own, so a plugin adds a command but never stands in for one the machine has, and never
for `holi`, which no plugin may name. A name already on the agent's `PATH`, or already taken by
another running plugin (the first by id keeps it), is refused rather than linked unreached; the
plugin's row in the settings tab says so, as the last rebuild left it, and so does the consent
dialog when its setup finishes.
The agent's `PATH` is judged as Holi's own with the usual install folders after it (`toolPath`), since
a Dock-launched Holi's own lacks them; a folder only the person's shell profile adds can still hold
a name that then leaves the plugin's command unreached. A plugin whose folder can't be read has its
commands refused, never the others'. The folder is rebuilt whole, one rebuild at a time, when the
vault opens, when setup finishes, on install, pin, unpin and remove, and whenever a pin or the
plugins settings change on disk (the settings tab's own write, a pull, a hand edit), which main
hears through the vault's snapshots (`onSnapshot` on a plugin's context), window or not; turning the
community plugin itself off empties it. A rebuild that fails is logged and never fails the step that
asked for it, and the row says so. When `.holi/state` or `.holi` is a link, the folder is not
rebuilt or emptied, the row says why, and the folder leaves the agent's `PATH`, both in the
environment Holi starts a session with and in the vault's Claude Code settings, which the next vault
snapshot brings up to date. New sessions start without it. A
link at the folder's own path stays off the `PATH` too, until the next rebuild puts a real folder
in its place. So nothing stale stays callable while the vault is open; while it
is closed, the folder stays as Holi left it. Its path never changes, so a running session sees the
change at once. It reaches a
session through its supervisor's environment, as `holi` does, so a supervisor started before this
Holi learns it at its next start. The consent dialog lists the commands; a call to one still asks
for permission like any other command, until the person allows it.

**Verbs through `holi plugin`.** A manifest's `cli` gives Holi's own command a plugin's verbs, so a
person types what the agent does, with named flags in any order:

```json
"cli": {
  "run": ["node", "bin/modelokale.mjs"],
  "verbs": { "login": "Sign in to the booking site", "book": "Book a room" }
}
```

```sh
holi plugin modelokale book --room "Garage 2" --start 2026-11-10T10:00 --end 2026-11-10T11:00
```

`run` is an argv like `check.run`, with `{vault}` its one placeholder. Each verb is a lowercase name
with one line saying what it does; its flags are the plugin's own, and Holi reads none of them.
`holi plugin` lists the plugins running in the vault with their verbs, and `holi plugin <id>` (or
`--help` in either place) one plugin's. A plugin that does not run here (off, not installed, not
allowed or not set up) and a verb its manifest does not name are refused, and nothing runs. So is an
option before the verb, which keeps the verb the third word for a rule that names it. Otherwise main
answers the `holi` script with `run`, the verb and every word after it as typed, the plugin's folder
and `HOLI_VAULT_ROOT`, and the script becomes that program (`exec`): its stdin, output, exit code and
signals are the caller's, and output streams, so a sign-in can print a link and wait. It runs where a
`bin` command does, as the caller, on the caller's `PATH`, never inside Holi. Every plugin has its
own space under its id, so a verb never clashes with a command on the machine or another plugin's,
and a rule reads as Holi's own do: `Bash(holi plugin modelokale book:*)`. Holi seeds no rule for
them, so each call asks until the person allows that verb. A broad `Bash(holi:*)` that a person adds
would cover every plugin's verbs too, as it covers `holi google send`. The consent dialog shows `run`
and the verbs. `bin` stays beside `cli`: a `PATH` command works while Holi is not running, which
`holi` does not.

**Nothing runs before consent.** A fetched release waits until the person allows that commit, in a
dialog naming the repository, version, commit, both commands, the commands it gives the agent and
what its verbs run, in body text, as the vault-app consent is. Consent is per `(id, commit)` in
`userData/plugin-consent.json`, with no expiry; a different commit asks again. Then setup runs once,
its output streamed into the dialog and kept in `setup.log`. A folder install asks nothing: it is
the person's own checkout.

**A readiness check.** A plugin that needs something outside Holi before it can work, such as a
setting switched on in a companion app, says how to tell in its manifest:

```json
"check": { "run": ["dashctl", "version"], "hint": "Switch on Let other agents control Dash in Dash" }
```

`run` is an argv like `setup`, with `{vault}` its only placeholder, run in the plugin's folder with no shell
and on the same `PATH`; it passes when it exits 0 within 10 seconds, and is killed with what it
started when it does not. `hint` is one short line for the person. Main asks it for each plugin that
runs in the vault: when the vault opens, when a plugin is turned on there, right after its setup
succeeds, and when the person clicks **Check again**, never on a timer. The last answer is kept in
memory per vault and plugin, and leaving the vault drops it. A failing check does not stop the
plugin: its skills and commands stay and it still counts as running. Its settings row and the
vault notice show the hint in place of "Ready", with **Check again** beside it.

**A row's status**, as settings and the vault notice show it: `not-installed` (pinned, absent here),
`pin-differs` (this machine has another release), `needs-consent`, `needs-setup`, `setup-failed`,
`ready`. A plugin is running where the vault turns it on and it is `ready`; only then does its claim
open its files.

**Opening a file starts its server.** The tab acquires the file's server and releases it when it
closes; tabs on one file share one server, and the last release stops it. Main picks a free port
from 3040 up, spawns `serve` in the plugin's folder as its own process group (on Windows, which has
none, as a tree that `taskkill` stops whole at once; `agent-sessions.md` has how), on `toolPath()`, with
`HOLI_VAULT_ROOT`, `HOLI_FILE` and `HOLI_PORT`, and waits up to 60 seconds for the port to take a
connection on 127.0.0.1 or ::1. The tab shows the server's output while it starts, and the output
and Start again if it fails or stops. A retained tab whose plugin can no longer run releases its
server and says why (for example, permission for a new version or a plugin turned off), with
**Check again** after restoring it in Settings → Plugins. If several plugins claim the file, a
non-running claim never shadows a running owner. Check again uses the same row refresh as settings
and vault changes: only the latest request in the current vault lifetime can apply its rows or
error, so an old answer cannot undo a restored frame, even after leaving and reopening the same
vault. A failed refresh shows an inline error and can be retried. Removing a vault and quitting stop its servers; switching the displayed vault is not vault removal.

**The frame** is `http://localhost:<port>/`, whichever loopback the server took (Vite takes ::1 on
macOS). While a server is up its origin is registered with the window guard: the frame may move
within it. An in-place HTTP(S) link leaving the origin opens in a native Holi browser
tab when Browser is enabled, otherwise in the system browser. New-window links retain
their system-browser behavior. The native guard rechecks source, window and displayed-vault
ownership before opening; it does not expose a frame API or credentials. A server opts into Vim hints by serving the file named by
`HOLI_BRIDGE_SCRIPT` as same-origin JavaScript and loading it in its document; the script
does not expose a general capability bridge. Native dialogs then participate in community
Vim hints, scoped to their visible controls; text editing and
custom overlay handling remain protected. See
[ADR 0009](../adr/0009-community-frame-browser-navigation.md).

**Rendered-source subscriptions.** A file plugin can opt into source display reporting by
serving `HOLI_RENDER_BRIDGE_SCRIPT` as a same-origin browser ES module. Its named export
`createRenderSourceReporter()` returns `pending(renderGeneration)`,
`installed({ renderGeneration, fingerprint })`, `failed(renderGeneration)` and `dispose()`.
Use monotonically increasing positive render generations and report installed only after
that entry's source has committed to the rendered view. The fingerprint is lowercase
SHA-256 of the exact entry bytes. Failure or a new pending render retires prior evidence;
dispose reports failure before dropping its listener.

The module announces `{type: 'holi:render-source:ready', version: 1}`. Holi sends
`{type: 'holi:render-source:handshake', version: 1, nonce, frameGeneration}` and the module
replies with `{type: 'holi:render-source:report', version: 1, nonce, frameGeneration,
renderGeneration, status, fingerprint?}`. Only installed reports include a fingerprint.
The module authenticates its parent, replies to its origin, caches the latest state for a
fresh handshake and does nothing privileged outside Holi.

Holi authenticates the current iframe window and exact loopback origin. Only an explicitly
visible, non-inert file frame can capture source, through an owner bound to the exact
acquired server lease and current installation authorization. Holi compares its own entry
fingerprint before consuming its existing subscription receipt. For `talk.deck`, this
acknowledges the `slides.md` entry inside that deck, not sibling files. Load, server readiness, missing
reporters and sidebar frames never mark content read. Pending/failure, malformed or stale
reports and frame, visibility, lock, upgrade, account, vault, policy or server lifetime
changes revoke pending evidence through publication. Main also binds owners to its native
renderer-document generation: top-document replacement, renderer loss and destruction
revoke them without renderer cleanup; child-frame navigation does not. Restored visibility
and relevant entry-history or subscription changes require a fresh handshake and producer
report before capture, including when an installation initially had no committed receipt.
Refreshing unread state after acknowledgement does not trigger another capture.
The iframe receives no subscription receipt, owner token or host capability. This is a
consented producer assertion, not OS
attestation; see [ADR 0020](../adr/0020-community-render-source-displays.md).

**Updates.** Holi asks GitHub for each release-installed plugin's newest release tag when a
vault opens, hourly while it stays open, and freshly when the settings section opens (main caches
a repository's tags for an hour, one read for every plugin in it). A newer one is offered as **Update to <version>…** on the
plugin's settings row and as a line in the vault notice, and stays offered until it is done, as
Holi's own update offer does, rather than a toast that could be missed. Updating fetches the
release, asks in the consent dialog, sets it up and, where the vault pins the plugin, pins the new
release, so its members are offered it in turn.

**The vault notice.** A vault that turns on a plugin this machine cannot run says so under the file
tree, with the one next step (install the pinned version, or allow and set up). A running plugin
whose readiness check fails is there too, with its hint and **Check again**.

The person can dismiss the first kind of line for one plugin in one vault, on this machine only.
The choice is kept by plugin id, not by version, so a newer pin stays dismissed until the plugin
runs here: once it is ready in that vault the dismissal is dropped, so a later pin it cannot run
yet shows its line again. It lives in the renderer's `localStorage` beside the tree's other per-vault view choices, and no vault file
changes, so the vault's other members still see their own notice. Settings still lists the plugin
and installs it. A failing readiness check and an update offer cannot be dismissed: they concern a
plugin running here.

**The agent knows the plugins.** The session overview the agent gets at each start names every
plugin the vault pins, whether the vault turns it on, and the commands it gives the agent
([agent-memory.md](agent-memory.md)), so it finds the plugin before it goes looking elsewhere.

## Sidebar destinations

A manifest may contribute one destination alongside Mail and Calendar without claiming a file:

```json
{
  "id": "daily-reader",
  "name": "Daily reader",
  "version": "0.1.0",
  "sidebar": {
    "label": "Daily reader",
    "icon": "newspaper",
    "shortcut": "⇧⌘N",
    "serve": ["node", "server.mjs", "--vault", "{vault}", "--port", "{port}"]
  },
  "agent": { "allow": [] }
}
```

The optional `shortcut` is a keyboard shortcut offered for opening the destination. It follows
Holi's plugin shortcut syntax and collision policy: conflicting shortcuts are omitted rather than
overriding a built-in or another destination.

The sidebar command accepts only `{vault}` and `{port}` placeholders and must pass the port.
Its process receives `HOLI_VAULT_ROOT` and `HOLI_PORT`, not `HOLI_FILE`. It uses the same server
supervisor, frame sandbox, navigation guard, readiness and lease rules as file servers. File and
sidebar servers have separate identities. The sidebar identity is namespaced by plugin ID, never
its display label; a plugin named Mail cannot replace Mail. A stopped plugin is not listed, and
an already-open destination explains unavailability and can be checked again after restoring it.

A sidebar may opt in to background operation with `"background": true` inside `sidebar`.
The field is strictly boolean; omitted or `false` keeps the server view-owned. Existing
manifest omissions are preserved, so their identities and delegation grants do not change.
An explicit field is part of the complete manifest identity and invalidates a prior
delegation grant when added or changed.

For an enabled, installed, consented and setup-ready plugin, the community activation
holds a lease on its existing authorized sidebar server in each active managed vault.
It starts without opening the view or creating an iframe or visible visit. A view takes
its own lease on that exact process and port; closing it leaves the activation's lease.
Each usable managed vault remains active independently of which vault is displayed.
This is not a daemon, scheduler or a second runtime: the same sidebar argv, environment,
readiness, authorization and supervisor apply. Nothing runs after Holi quits or that
vault is removed.

Disabling the plugin or Community, losing code consent, replacing its installation,
pin or manifest, removing it, or disposing its vault cancels pending starts and stops
the old exact server, including view leases. Replacement waits for owned teardown;
unconfirmed native cleanup stays a failure rather than authorizing another process.
Delegation reconciliation precedes replacement admission, without holding the machine
mutation queue across readiness or provider drains. Granting agent access restarts a
held background server so it receives the newly approved serve-generation credential.
Background operation itself grants no agent access.

Startup and unexpected exit failures appear through the existing row check hint and
**Check again** action. Listing rows or refreshing snapshots never silently retries a
failed identity. Check again, a changed identity, a new activation or a successful view
start can recover it. The consent dialog shows the sidebar command and background
lifetime; Settings retains that disclosure for trusted development folders too and
explains that disabling the plugin stops it. Agent approval remains separate. See
[ADR 0028](../adr/0028-community-background-sidebar-servers.md).

Icons are bundled names, not URLs or supplied SVG: `plug` (the default), `rss`, `newspaper`,
`book-open`, `layout-dashboard`, `globe`, `inbox`, `calendar`, `mail`, `bookmark`, `music`,
and `chart-no-axes-combined`. The label is one non-empty line, at most 80 characters.

## Delegating agent runs

`agent.allow` declares the static rules a plugin requests for its background runs. It grants
nothing by itself. Settings asks separately to let the plugin choose prompts, spend agent usage
and send vault data to the configured provider. This approval is required for development folders
too; installation consent never implies delegation consent. Native permission prompts remain: on
Claude Code these rules add to existing permissions. File tools ask before writing what steers
agents even when an allow rule covers it, unless a stronger rule denies the write
([ADR 0085](../adr/0085-a-background-run-asks-before-it-writes-what-steers-agents.md)).
Claude Code receives these allow rules, Codex receives its existing job permission rules, and Pi
does not enforce these declarations as tool restrictions; its approval dialog says so.

The rules are read by the check a Holi's and a schedule's `allow` gets
([ADR 0051](../adr/0051-one-shared-check-for-allow-rules.md)), with one shape more
(`readPluginAllowList`): a write rule begins with a folder's name, as `Edit(digests/**)`, or names
one file type or one whole file name in every folder, as `Edit(**/*.meeting)`, `Edit(*.meeting)` or
`Edit(**/journal.md)`. A shell rule names its command, as `Bash(git log:*)`. A type is letters and
digits only, one per rule, and a part of a name with a wildcard (`Edit(**/a*.md)`) is refused. Types
that hold notes, instructions, settings, keys or programs are refused (`md`, `txt`, `json`, `yaml`,
`js`, `html`, `app`, `env` and others): name the folder instead, as `Edit(digests/**/*.md)`. The
approval dialog says beside a rule for every folder that it covers every file of that type or name in
the vault and whatever is in a folder so named, and says when the type is not one the plugin's
`opens` or `folder` declares. When a rule reaches every folder, Holi starts the run on Claude Code
with hidden files, `.local.` files and agent instruction files denied. A rule holding a control
character or one that reorders text is refused.

A rule the configured agent cannot start a run with is refused too. A Codex job starts only with
read tools and `Edit(folder/**)` rules, so there a file type, a single file and every shell rule are
refused. Pi refuses every rule that reaches every folder, because it would not keep a run to it.

A plugin with a refused rule still installs and runs, but cannot be approved: its row in Settings
says its rules are refused, the dialog shows the reason, its serve process gets no agent route and
none of its runs start. A stored grant is removed when the rules are refused on every agent, and
kept unused when only the configured agent refuses them. A background server is
replaced when its effective delegation access changes, so one started without
credentials does not keep running once a retained grant becomes available again. See
[ADR 0063](../adr/0063-a-community-plugins-allow-list-is-checked-where-a-run-is-delegated.md) and
[ADR 0073](../adr/0073-a-community-plugin-may-write-by-file-type.md).

A machine-private grant in `userData/plugin-agent-consent.json` is bound to the vault, installation,
manifest and pin snapshot, declaration and configured provider. A changed identity requires approval
again. Revoking tells the plugin's running sessions to stop before it writes the file, and stops them
also when the file cannot be written ([ADR 0053](../adr/0053-unreadable-machine-files-are-set-aside.md)).
Explicit revocation reports a newer or stuck grant file after draining runs; best-effort lifecycle
cleanup can leave that file in place. While the file of plugin consents cannot be read, a plugin from
a release does not run, so its sessions are told to stop too, but the grant is kept and applies again
once the file can be read.
While Holi cannot read which agent is the default
([agent sessions](agent-sessions.md)), the grant is kept and gives no access: no route, no new run.
A plugin that is turned off, removed or changed meanwhile still loses its grant, and its runs stop.
**Revoke agent access** stays in Settings. Grant and revoke are UI-door capabilities, not agent CLI commands. There is no privileged
run-launch member in preload, the iframe or its hint bridge. This is a trusted-code approval, not an operating-system
sandbox: community processes already run with the person's machine permissions.

An approved plugin's Holi-launched **serve process** receives `HOLI_AGENT_URL` and
`HOLI_AGENT_TOKEN`. Setup and readiness checks do not. POST JSON to that URL with the token in
`X-Holi-Plugin-Token`:

- `{"method":"start","prompt":"Write today's digest into digests/","name":"Daily digest"}`
- `{"method":"list"}`
- `{"method":"stop","id":"<owned run id>"}`

With `"agent": { "allow": ["Read", "Edit(digests/**)"] }` that run may read the vault and write
under `digests/` without asking, and both rules are ones a Codex job starts with.

The JSON reply is a run record, or an array for list: `id`, `provider`, `name`, `state` and an
optional `error`. The ID is plugin-owned, not the underlying agent session ID. Requests cannot
select a vault, another plugin, provider or additional permissions. Prompts are non-empty and at
most 100,000 characters; names are one line of at most 100. Results belong in vault files; this
API does not promise a provider-independent transcript. Runs appear in Holi's ordinary agent
sessions with a `[community:<id>]` name prefix. A run waiting for an answer reports
`needs-you` and returns to `running` when work resumes. Claude Code reports a finished
turn as idle, which the plugin sees as `completed`. Pi and Codex supply explicit
outcomes. Neither completion nor absence releases ownership of the session.

The private credential is bound to that exact serve generation. It cannot authenticate the CLI or
another plugin's route. Browser Origin requests and preflights are refused. Credentials are not
returned in settings rows or written into the vault. Closing the server revokes its credential,
not its owned runs; reopening obtains a fresh credential and can list those runs. Runs are owned
by the plugin installation in that vault, not by the displayed tab. Switching the displayed vault
does not end them. Revoking approval, disabling the plugin, changing its provider or declaration,
updating or removing its installation drains pending launches and owned runs. A late successful
launch is stopped, and a failed stop blocks replacement rather than being treated as success.
Pi retains a stop receipt after its process and ownership have drained, even when its visible
session expires. Cleanup joins an owned Pi run or uses its receipt instead of falling through to
Claude Code, including during shutdown after ordinary agent admission is revoked. The original
vault identity remains attached to cleanup; launch and follow-up admission stay closed. Missing
sessions without a receipt still do not count as successful teardown, and failed physical drain
remains a failure.
See [ADR 0008](../adr/0008-community-plugin-agent-delegation.md) for the trust and lifecycle decision.

## Rules

- No community plugin code loads into Holi's processes. Main spawns its commands, as it spawns
  `git`, `claude` and `typst`.
- Installing, consenting, setting up and serving open only the UI door: an app or the agent cannot
  ask for code to run.
- A server is stopped by group only while its pid still leads the group Holi started
  (`main/process-group.ts`): a reaped pid may already be someone else's.
- `serve` must be the server itself, not a launcher that exits and leaves it running. Holi signals
  the group only while the process it started still leads it, so a server whose leader has gone is
  not stopped.
- A tab releases its server by the lease its acquire returned, once that acquire has answered, so a
  release cannot overtake the acquire it undoes.
- The frame has `allow-same-origin`, unlike a vault app's. The loopback origin is never the
  renderer's, so it cannot reach Holi's document; a dev server's module scripts fail CORS from an
  opaque origin without it.
- A community plugin may not take a first-party plugin's id, or the vault's `plugins:` switch would
  turn both.
- Code never goes in the vault. A plugin's `node_modules` would be scanned by the watcher, and only
  the `.local.` marker keeps a file off the history.

## Rejected

- **A plugin's commands first on `PATH`, as Holi's own `holi` is.** A plugin could then answer to
  `git` or `node` for the agent; last on `PATH`, with taken names refused, it can only add.
- **Main running a plugin's verbs**, as it runs `setup`, `serve` and `check`. Its output would come
  back only once it ended, over the bridge's buffered answer, with no stdin, no streaming for a
  sign-in that waits, and a new way to carry stdout, stderr and the exit code; the script running
  it in its own place gets all of them as a command on `PATH` does.
- **Declaring each verb's flags in the manifest.** It would give usage and early errors at the cost
  of a grammar for plugin authors to learn and Holi to keep; the verb's own `--help` gives the first,
  and a plugin's flags are its business.
- **A seeded ask rule for `holi plugin`.** Ask outranks allow, so it would override a person's own
  allow for one verb and ask forever; nothing seeded allows the verbs, so they ask already.
- **Automatically granting manifest rules.** Calls to a plugin's command still ask. An
  `agent.allow` declaration is a separate background-run request and applies only after explicit
  provider-bound delegation approval; it never pre-allows the plugin's own commands.

- **Loading plugin JavaScript into main or the renderer.** A deck needs a Node server anyway, and a
  process boundary keeps plugin code out of the processes that hold the token and the vault.
- **Renderer-only third-party plugins in a vault-app sandbox.** Cannot run Slidev, or anything else
  that needs a build tool at runtime.
- **Committing plugin code into the vault, as Obsidian does.** Its `node_modules` and build output
  are far too large to sync.
- **A curated list, as Obsidian's `community-plugins.json`.** Someone has to accept each plugin
  before it can be found; the topic lets anyone publish one, and consent is the gate.
- **Code search for `holi-plugin.json`.** GitHub does not index a private repository promptly, so a
  team's own plugin would not be found.
- **Downloading release assets.** Needs a published artifact per release; a tag cloned with git
  needs nothing but the tag, and works for private repositories with the same token.

## Code

- `packages/shared/src/community-plugin.ts`: the manifest and pin grammar, `opensPath`,
  `pluginServerOrigin`, `PLUGIN_COMMANDS_DIR`.
- `apps/desktop/src/plugins/community/main/`: the install store, fetch, the topic search, setup,
  consent, the readiness checks (`checks.ts`), the supervisor, the agent's commands (`commands.ts`),
  the verbs of `holi plugin` (`verbs.ts`) and the `community.*` and `plugin.run` capabilities.
- `apps/desktop/src/main/bridge/cli.ts`: a command that is its namespace (`rest`) and the program
  the script runs in its place (`cliRun`, `runScript`).
- `apps/desktop/src/plugins/community/renderer/`: the tab (`PluginFrame`, `plugin-frame.tsx`), the settings section, the
  consent dialog and the vault notice.
- `apps/desktop/src/main/window-guard.ts`: `originFrameExit`.

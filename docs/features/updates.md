# Updates

Holi updates itself. CI builds a signed, notarized macOS app and an x64 Linux deb and AppImage from
`main` (and an unsigned x64 Windows installer, as a dev prerelease only) and publishes them as a GitHub release of `syv-ai/holi`; the installed app finds it there, downloads it in the background, and
installs it when Holi next quits. There is no update server: the release is the feed, and its notes
are the release notes. A release's newer skills and hooks are offered to each vault, or brought in
on open by a vault that asks for that.

## How it works

**Shipping stable is bumping the version.** On each `main` push, `.github/workflows/release.yml`
checks the version in `apps/desktop/package.json`. If `v<version>` has no tag, it builds arm64
macOS and x64 Linux with `electron-builder` (`apps/desktop/electron-builder.yml`) and publishes,
once both have built, the dmg, zip, blockmaps and `latest-mac.yml` with the deb, AppImage and
`latest-linux.yml`. Existing tags skip stable publication; concurrent builds cannot
overwrite its assets. Every push keeps its own CI run.

**Every `main` commit also gets a dev prerelease**, `<next patch>-dev.<run number>`, built by the
same workflow. A lightweight job calculates the version and tag before the macOS, Linux and
Windows packaging jobs run in parallel. Each uploads its assets as a workflow artifact. Once
macOS succeeds, one publisher creates or updates the release and uploads its assets and feed
before making it visible. Independent Linux and Windows publishers then add their own assets
and feeds once their builds finish and the release exists. Neither platform delays macOS
publication or blocks the other if its build fails. Until its feed is there, a Linux or Windows
dev client simply finds it on a later check. Re-runs reuse the run number and tag and replace
the same assets. Each release contains every commit before it, so a commit whose build failed
is covered by the next one that succeeds. Publishing retries a failed GitHub API call a few
times before it gives up. When a commit's dev prerelease fails or is cancelled and no newer one
exists, the workflow opens a single issue labelled `dev-release-failed` (a later failure updates it), and the
next dev prerelease at least as new closes it. Without that the dev channel would fall behind
`main` and nobody would notice.

**Signing and notarizing happen inside `electron-builder`.** It signs with the Developer ID
certificate in `CSC_LINK`/`CSC_KEY_PASSWORD` under the hardened runtime and
`build/entitlements.mac.plist`, then notarizes and staples the `.app` (from `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) before it makes the dmg and zip, so both carry a
stapled app. The workflow then checks `codesign`, `spctl` and `stapler`. The updater installs from
the zip, and macOS refuses an update that is not signed by the same team as the running app.

**Linux is unsigned.** There is no platform signature for the updater to check; it verifies the
download against the sha512 in `latest-linux.yml`. The deb puts Holi in the app menu and registers
`holi://` links, and its updates install through `pkexec`, which asks for a password. The installer
runs after the quit's teardown, so when the password prompt is cancelled or the install fails Holi
says why and closes rather than stay open with its vault stopped; the next launch offers the update
again. The deb declares ALSA (`libasound2t64 | libasound2`) beside electron-builder's default
dependencies, without which a clean Ubuntu 24.04 installs Holi but cannot start it. The AppImage
runs without installing and replaces itself. Ubuntu 24.04 needs `libfuse2t64` to start an AppImage.
**Open at login** does nothing on Linux, where Electron has no login items.

**Windows is unsigned.** The installer is a one-click, per-user NSIS `Holi-<version>-win-x64.exe`
(`win:` and `nsis:` in `electron-builder.yml`): no wizard, no administrator prompt, Holi in
`%LOCALAPPDATA%\Programs\Holi`, Start menu and desktop shortcuts, and Holi started when it
finishes. Uninstalling from Settings → Apps leaves `%APPDATA%\Holi` (the app's own data) and the vault
clones in `%USERPROFILE%\Holi`. SmartScreen warns once, on the first install ("More info", then "Run anyway"); an update the
app downloads itself does not go through the browser, so it does not warn again. SmartScreen
checks only files marked as downloaded from the web, so an install that skips the warning is one
without the mark: download the release asset in PowerShell with `Invoke-WebRequest` or with
`curl.exe`, or tick **Unblock** in the file's Properties after a browser download. Windows 11
Smart App Control, where it is turned on, blocks unsigned apps outright instead of warning. Like Linux, the
updater checks the download against the sha512 in the feed file. Windows has only dev builds for
now: `build-prerelease-win` supplies the `.exe`, its `.blockmap` (so the next update downloads only what
changed) and `dev.yml` to its independent publisher when its parallel build succeeds. electron-updater names a
Windows feed after the channel with no platform suffix, so `dev.yml`
does not collide with `dev-mac.yml` and `dev-linux.yml`. There is no stable Windows feed, so an
install that never chose a channel follows the dev channel (`defaultUpdateChannel`,
`src/main/updates/state.ts`); macOS and Linux follow stable. Only a chosen channel is written to
`updates.json`, so changing another setting never pins an install to the default. Because of that, **Dev prereleases**
is already on there, and turning it off points a Windows install at a stable release that has no
Windows file: its checks then fail until it is turned back on. Install is the same **Restart now** /
**Later** dialog, and `quitAndInstall()` runs the installer and starts Holi again (`--force-run`,
which electron-updater passes unless the install is silent). Holi needs Git for Windows,
since it shells out to the system `git`. The job does not rebuild native modules: `node-pty` ships a
prebuilt `win32-x64` binary that loads in Electron. `.gitattributes` keeps text LF on every checkout:
the vault seed files are bundled as text and matched by content hash, so a CRLF checkout on the
Windows runner would ship seeds no vault recognises. `build/installer.nsh` puts a first install in
`Programs\Holi` (not the folder named after the scoped package) and removes the `holi://`
registration, which the running app made, on uninstall.

**The updater** is `electron-updater` in main (`src/main/updates/updater.ts`), for packaged apps
only. It checks ten seconds after launch, every four hours, on focus and on wake. `shouldCheck`
(`src/main/updates/state.ts`) enforces a five-minute cooldown and pauses checks while an update
downloads. electron-updater downloads it automatically; main pushes status through `updates:status`
and `trpc.updates.*`. Checks go on once an update is ready: a newer release found then supersedes
it, its download starts at once, and the ready prompt returns for the newer version. electron-updater
installs only its latest finished download, which nothing hands to Squirrel on macOS until the
install (`autoInstallOnAppQuit` is off), so the version the prompt names is the one installed.

**A ready update asks once.** When the window is visible and no other dialog is open, Holi shows a dialog naming the version, with its release notes under **What's new** (the same notes, loading state and Retry as Settings → Updates, in a scrolling region), a link to the release on GitHub, and **Restart now** and **Later** (`features/shell/ready-update-dialog.tsx`). Nothing is focused on open, so a stray Enter restarts nothing. The prompt waits behind another dialog and appears when it closes. Restart uses the guarded install path and stays pending while it runs; if the guard declines, the prompt stays open, and if the install fails a toast says so. **Later** dismisses this version on this release channel on this machine (`localStorage`). Escape, its close button or a click outside closes the prompt temporarily; Holi offers it again the next time its native window becomes visible, or immediately for a newly ready candidate.

**Installing is a quit.** A downloaded update installs on any quit. **Restart to update** runs the
same path as ⌘Q first: the plugins' quit questions (a busy agent session asks), then the teardown
that flushes, commits and pushes the vault, and only then `quitAndInstall`. Declining the question
keeps Holi open and the update ready.

**Unconfirmed cleanup keeps Holi open.** Ordinary quit and update restart share a
single-use shutdown authorization. If teardown fails after some plugins stop, a
native notice explains that features may be unavailable and cleanup is unconfirmed.
**Keep Holi open** preserves the window; **Copy diagnostics** copies bounded,
credential-redacted nested causes for investigation. Preserve editor work and check
affected local files and processes before trying quit again. Holi neither force-exits
nor reactivates plugins or resets ownership latches; restarting is not a proven
repair. MDX admission stays paused after uncertain teardown, and the updater never
installs without confirmed cleanup.

**Where you meet it.** While an update is ready, the avatar at the sidebar's foot carries a dot in
the brand colour, and its account menu opens on the version and **Restart to update**, the menu's
one item filled in the brand (`DropdownMenuItem` `variant="primary"`). The menu also gains an
**Updates** group when there is something else to do: try again when a download failed, the skills
offer, and what the update on open did (`features/sidebar/account-menu.tsx`). Those do not earn the
dot: one mark that could mean any of them would not say which, and only the ready update waits on
a click to take effect; a failed download is tried again by the next check, and the skills offer
waits harmlessly in the menu and in Settings → Updates. It stays until acted on; a toast would be missed. Settings →
**Updates** shows the running version, where the updater has got to, **Check now**, and **Update
automatically**, which turns the background checks off (stored in `userData/updates.json`). A
person's own check ignores the cooldown and the preference. **Dev prereleases** opts this app into
the development release channel. Switching channels immediately checks and downloads from the
selected feed. Turning dev off selects stable and downloads its latest release, even when that
version is older than the installed one; **Restart to update** installs the downloaded stable
version. **Release notes** are each release's GitHub notes, for the version found and the one
running, shown in a dialog from their row and fetched from GitHub's releases API by tag (`v<version>`) when first shown
(`src/main/updates/release-notes.ts`, `trpc.updates.notes`). They are Markdown, rendered as formatted
text (headings, lists, emphasis, code, links) from `marked`'s tokens straight into React elements
(the `MarkdownText` composite, inside `ReleaseNotes`, which the ready dialog shares), so nothing in them ever becomes HTML: raw HTML shows as its text. A link opens
in the browser and only when it is `http:` or `https:`; any other is shown as its words. Below them
is a link to the release built from the tag; a version with no release, such as a local build, has
none. GitHub not answering (offline, rate
limited, down) is said as such, with **Retry**, and asked again on the next showing. Beside them, **Open at login**,
this machine's login item and the one place it is asked: Holi starts with its window loaded but out
of sight, so the vault opens, syncs and fires its reminders from the start.

**A release's skills reach a vault by asking.** Skills and hooks are the vault's once written, so an
app update leaves every vault's copies where they were ([agent config](agent-config.md)). Whenever a
vault opens, Holi asks, writing nothing, whether this release would bring it any (`skills.status`).
While it would, the account menu offers them, with how many files: **Update skills**
runs the ordinary update, conflicts and all, and **Not now** puts the offer off on this machine
until a later release changes what is pending (`localStorage`, never the vault). An app update
then reaches a vault's skills on the next open, with one click.

**A vault can take them on open.** `autoUpdateSkills` in `.holi/settings/app.yaml` (Settings →
Updates, **Update skills automatically**) is committed, so a team answers it once. When it is on,
main runs the update itself, in sequence: after the open is through (seeded, opened, its plugins
started) and after the vault's first pull has caught up with its remote, which the open asks for
then rather than waiting for a focus or the pull timer. A teammate may already have brought the
release in, and an update ahead of the pull would write it twice. It writes only what
`pendingShipped` reports, with the same rules for a file the vault edited; a file that differs
from every shipped version with no base on this machine is left alone rather than staged as a
conflict nobody asked about. A
vault left before then is not touched, and one skills update runs at a time, asked for or not.
Main pushes what changed (`vault:skills`), and the account menu and Settings → Updates say it, naming the files,
until **Done** or the vault is left; the vault is not offered the update meanwhile. Unasked, it
starts no session: a conflict stays staged beside its file and the item offers **Merge with the
agent**, which starts the session Update skills would have. A failure is quiet.

**Which release a vault's skills are from.** The seed state (`seed-state.local.json`) records the
Holi version that last wrote shipped files on this machine, at creation, on a plugin's first
enabling, or by an update that brought something in and left no conflict. It is never lowered.
`skills.status` answers it with what is pending; the offer, Settings → Updates and
`holi skills status` say it. It is machine-local like the bases beside it: a
committed version would claim, on a teammate's machine, a write that never happened there. The
cost is a clone with no seed record (a teammate's fresh clone): it cannot tell a shipped skill the
team deleted from one the vault never had, so an update there writes the deleted skill back, as a
change the team sees in the commit and can delete again.

**Dev and installed are separate apps.** The packaged app is named Holi through
`extraMetadata.productName`, so its `userData` is `Holi/`, while `pnpm dev` keeps `@holi/desktop/`.
A dev build reports updates as unsupported.

Shipped seed updates and frozen once-seeded files follow [the seed lifecycle decision](../adr/0010-user-owned-vault-seeds.md).

## Rules

- A stable release is immutable: a new build is a new version, and stable assets are never
  overwritten. The dev prerelease uses the CI run number in its version and bundle metadata;
  rerunning the same workflow run reuses that prerelease tag and deliberately replaces its assets.
- An update is never installed behind someone's back mid-session; it waits for a quit or the button.
- Stable is the default channel, except on Windows, which has only dev builds and starts there. Dev
  prereleases are otherwise an explicit per-app opt-in, and switching back to stable can install an
  older version on restart.
- A vault's files change only when someone asks: by default the skills offer writes nothing until
  Update skills is chosen. A vault can opt in to updating on open (`autoUpdateSkills`, committed);
  it is off by default, runs exactly the asked-for update, and never starts an agent session.
- Repository secrets the workflow needs: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`,
  `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. `GITHUB_TOKEN` publishes the release.

## Rejected

- A toast per found update: missed once, the update is missed, and each background check stacked
  another.
- Failing CI on a pull request that does not bump the version: most merges should not ship.
- Release notes from `electron-updater`: it has them only for the version it found, as HTML that
  would need sanitizing, and none for the running one.
- Starting the conflicts' agent session on an update run on open: a session nobody asked for, at
  the moment the vault is opening.
- The release a vault's skills came from in a committed file: it would claim, on a teammate's
  machine, a write Holi never made there.
- A separate notarize step on the dmg after packaging: notarizing the app before packaging staples
  the app inside both the dmg and the zip, which the zip alone cannot be.

## Code

- `apps/desktop/src/main/updates/`: the state machine, the `electron-updater` wiring and the
  release notes
- `apps/desktop/src/renderer/src/state/updates.ts`: the status mirror and its actions
- `apps/desktop/src/renderer/src/features/sidebar/account-menu.tsx`: the dot on the avatar for a ready update,
  Restart to update, and the vault's skills offer
- `apps/desktop/src/renderer/src/features/shell/ready-update-dialog.tsx`: the ready update's dialog;
  `composites/release-notes.tsx` and `hooks/use-release-notes.ts`: the notes it shares with Settings
- `apps/desktop/src/main/vault/seed/update.ts` (`pendingShipped`), `seed/state.ts` (`release`),
  `seed/update-on-open.ts`, `state/skills.ts`: the skills offer, the update on open and its notice
- `apps/desktop/src/renderer/src/features/settings/pages/updates-page.tsx`: Settings → Updates
- `apps/desktop/electron-builder.yml`, `.github/workflows/release.yml`: packaging and release;
  `apps/desktop/build/installer.nsh`: the Windows installer's folder and uninstall cleanup;
  `.gitattributes`: LF seed files on every checkout;
  `.github/actions/setup/`: the install and build every release job runs first

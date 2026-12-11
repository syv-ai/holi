/**
 * The app: one window, one signed-in GitHub session, independent managed vault runtimes.
 *
 * Read the order in `whenReady` as a dependency chain: the session before the
 * host (the host hands git a closure over its token), the host before the
 * router, and the window before anything pushes to it.
 *
 * `electron-vite` resolves imports without typechecking, so an unresolvable
 * import anywhere on this path stops the window opening at all.
 */
import { applyLiquidGlass, wantsLiquidGlass } from './liquid-glass'
import { createOpenIntentQueue, type OpenIntent } from './open-intents'
import { realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  configureSnapshotProfile,
  recordSnapshotMetric,
  snapshotProfileEnabled,
} from './snapshot-profile'
import { createSnapshotPublication, snapshotCandidateEnabled } from './vault/snapshot-candidate'
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  net,
  protocol,
  webContents,
  session as electronSession,
  shell,
  type Tray,
} from 'electron'
import { HOLI_LINK_SCHEME, MDX_RESOURCE_EVENTS, holiLinkInArgv } from '@holi/shared'
import { openHoliLink as openCheckedHoliLink } from './holi-link-opener'
import { requestFlush } from './flush'
import { captureTab } from './tab-capture'
import { isApplicationSender, unauthorizedApplicationSender } from './application-sender'
import { vaultScheme } from './vault/asset-protocol'
import { pageScheme } from './vault/page-protocol'
import { createSession } from './github/electron'
import { canonicalGitHubRemote, createMdxTrustStore } from './mdx-trust'
import { createMdxConsentStore } from './mdx-consent'
import { trackMdxDocument } from './mdx-document-lifetime'
import { createMdxResources } from './mdx-resources'
import { createMembersCache } from './github/members-cache'
import { createCommitAuthors } from './github/commit-authors'
import { installHoliCli } from './bridge/cli'
import { installNodeFallback } from './bridge/node-fallback'
import { loadLoginPath } from './bin'
import { createCapabilityHost } from './capabilities/dispatch'
import { CapabilityError } from './capabilities/error'
import { vaultNotOpen } from './capabilities/fences'
import { createCapabilityRegistry } from './capabilities/registry'
import { vaultCapabilities, VAULT_NAMESPACES, type SkillsUpdated } from './capabilities/vault-caps'
import { commentCapabilities, COMMENT_NAMESPACES } from './vault/comment-capabilities'
import { pulledMentions } from './vault/note-comments'
import { pulledTaskMentions } from './vault/task-mentions'
import { coreSeed } from './vault/seed/core'
import { MAIN_PLUGINS } from '../plugins/main'
import { install } from './plugin-host/installed'
import { createPluginHost } from './plugin-host/host'
import { createAppFrameLeases } from './plugin-host/app-frame-leases'
import { trackAppFrameDocuments } from './plugin-host/app-frame-navigation'
import { appLeaseFromHost } from '../plugins/apps/shared/bundle'
import { createNativeRequestWindows } from './plugin-host/native-request-windows'
import { pluginEvents, type PluginEventsDeps } from './plugin-host/events'
import { frameSchemes, schemeEntries, serveScheme } from './plugin-host/schemes'
import {
  changedBy,
  describeUpdate,
  pendingShipped,
  updateConflictPrompt,
  updateShipped,
  type UpdateReport,
} from './vault/seed/update'
import { updateOnOpen } from './vault/seed/update-on-open'
import { readSeedState } from './vault/seed/state'
import { readVaultSettings } from './vault/settings'
import { createReleaseNotes } from './updates/release-notes'
import { createVaultPreCommit } from './vault/hooks/pre-commit'
import { registerGitRoutes } from './vault/git-routes'
import { registerIpc, listenForPluginMessages, createRendererFlushChannel } from './ipc'
import { createActivityLog, scrubSecrets } from './activity/log'
import { logsCapabilities } from './capabilities/logs-caps'
import { captureConsole, createAppLog, rendererLevel, type AppLogEntry } from './logs/app-log'
import { createTerminals } from './terminal/terminals'
import { pathToFileURL } from 'node:url'
import { guardNavigation } from './window-guard'
import { createRouter } from './router'
import { createCoreServices, createUiReports } from './capabilities/services'
import { createVaultHost } from './vault/active-vault'
import { startRegisteredVaults } from './vault/startup'
import { createSubscriptions } from './vault/subscriptions'
import { createManagedCommitProvenance } from './managed-commit-provenance'
import { prepareManagedClone } from './vault/prepare-clone'
import { createRuntimeGate } from './vault/runtime-gate'
import { drainShutdown, settleVaultForQuit } from './shutdown'
import { createQuitCoordinator } from './quit-coordination'
import { createMdxAdmission } from './mdx-admission'
import { createMdxExecutionHost } from './mdx-execution'
import { finishQuit } from './quit-tail'
import { formatAppLogDiagnostic } from './logs/diagnostic'
import { VaultRegistry, vaultRoot } from './vault/registry'
import { scanVault } from './vault/vault-store'
import { showNotification, type NativeNotice } from './notifications'
import { createTray } from './tray'
import { createUpdater, type Updater } from './updates/updater'
import { installAppMenu } from './menu'
import { createBridgeEnv } from './bridge/env-file'
import { createBridgeServer } from './bridge/server'
import { createFrameOrigins } from './frame-origins'
import { publishCliEndpoint, type CliEndpoint } from './bridge/cli-endpoint'
import { createCliTargetResolver } from './bridge/cli-target'
import { createVaultCliInstallations } from './bridge/vault-cli'
import { enterDemoMode } from './demo-mode'

// First, before anything reads `userData` (docs/architecture.md, State outside the repo).
const demo = enterDemoMode(app)
configureSnapshotProfile(app.isPackaged, demo !== null)

// The plugins this build has: the one place main imports them.
install(MAIN_PLUGINS)

/** The origins plugins frame right now (`PluginCtx.frameOrigin`), which the
 *  window guard confines; live, as their servers start and stop. */
const { origins: FRAME_ORIGINS, acquire: acquireFrameOrigin } = createFrameOrigins()

/** What seeds every vault, core first: its `.gitignore` is written before
 *  any file that could be committed. Enabled plugins' seeds follow. */
const CORE_SEEDS = [coreSeed(MAIN_PLUGINS.map((p) => p.info))]

// Declared before the launch check below, which starts `main()` synchronously:
// a `let` still in its temporal dead zone would throw during startup.
let mainWindow: BrowserWindow | null = null
let openCommunityLink: (win: BrowserWindow, url: string, current: () => boolean) => void = () => {}
let mdxDocumentReady = () => false
let invalidateMdxDiagnostics = (_retireDocument?: boolean): void => {}
let closeMdxDiagnostics = (): void => {}
let appFrameLeases: ReturnType<typeof createAppFrameLeases> | null = null
let mainEntryDocument: string | null = null

const authorizeApplicationSender = (
  event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
): boolean =>
  isApplicationSender(
    event,
    mainWindow?.isDestroyed() ? null : (mainWindow?.webContents ?? null),
    mainEntryDocument,
  )

// Held at module scope, not inside `main()`: a `Tray` that gets garbage-collected
// vanishes from the menu bar, so it must outlive the setup closure. It exists
// only while some plugin works in the background (`MainPlugin.background`).
let tray: Tray | null = null

/** Why Holi stays open with its window closed: what each plugin working in
 *  the background says. Empty, closing the last window quits, as in any app. */
let inBackground: readonly string[] = []

// Every scheme this build serves, core's then each plugin's: vault assets, an
// html file's page, and whatever plugins add (vault apps' `holi-app:`).
// Electron takes them only before app-ready, so they are declared at module
// top level, not in main().
const SCHEMES = schemeEntries([vaultScheme, pageScheme], MAIN_PLUGINS)
protocol.registerSchemesAsPrivileged(
  SCHEMES.map(({ scheme }) => ({ scheme: scheme.scheme, privileges: scheme.privileges })),
)
const FRAME_SCHEMES = frameSchemes(SCHEMES)

// A screen share's system audio on macOS (`getDisplayMedia` with
// `audio: 'loopback'` below): Chromium's Core Audio tap, behind a feature flag.
// Switches are read at startup, so this is set at module top level too. Only
// macOS reads the flag; Windows has loopback audio without one.
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('enable-features', 'MacCatapLoopbackAudioForScreenShare')
}

/** A path main asks the renderer to show in a tab (`vault:open`). */
interface OpenRequest {
  remote: string
  path: string
  heading?: string
  kind?: 'directory'
  /** False when the tab opens without the caret moving into it. */
  focus?: false
}

/**
 * The renderer that said it can take an open (`vault:open-ready`, sent once its
 * vault has landed), or null while none has: a fresh window's page has not
 * loaded, or is still opening its vault, whose landing would bury the tab.
 * Opens asked for meanwhile wait in the shared open-intent queue.
 */
let openTarget: Electron.WebContents | null = null
const heldOpenIntents = createOpenIntentQueue()

function sendOpenIntent(contents: Electron.WebContents, intent: OpenIntent): void {
  const { channel, ...request } = intent
  contents.send(channel, request)
}

/**
 * Holi links (docs/features/holi-links.md), clicked anywhere on this machine.
 * macOS hands them to `open-url`, which can fire before the app is ready, so
 * the listener goes on at once and a link waits in `heldLinks` until `main()`
 * can answer it (`openLink`). Windows and Linux pass a link in argv instead:
 * at launch, and to the running Holi through `second-instance`.
 */
const heldLinks: string[] = []
let openLink: ((url: string) => void) | null = null
/** `main()`'s create-or-focus for the window, once it has made the first one. */
let showWindow: (() => void) | null = null
const takeLink = (url: string): void => {
  if (openLink === null) heldLinks.push(url)
  else openLink(url)
}
app.on('open-url', (event, url) => {
  event.preventDefault()
  takeLink(url)
})

// A second launch must not happen at all: one Holi process owns every vault,
// so excluding a second app excludes a second writer on every clone, without a
// per-clone lockfile's stale-lock handling. Must be claimed BEFORE `whenReady`.
// Everything Holi prints, for the bottom panel's Logs
// (docs/features/status-bar.md). Listening from the first line main prints,
// so a launch's own lines are kept before there is a window to send them to.
let pushLog: (entry: AppLogEntry) => void = () => {}
const appLog = createAppLog({ onEntry: (entry) => pushLog(entry) })
captureConsole(appLog)

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void main()
}

/** The main window. `show: false` for a launch at login: its page still loads
 *  and opens the vault, out of sight until the tray's Open Holi or the dock. */
/** Restore, show and focus `win`: out of the dock, the tray or behind others. */
function bringForward(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** The title band's height: `h-11` on the header in
 *  `renderer/src/features/shell/title-bar.tsx`. Change the two together. */
const TITLE_BAND_HEIGHT = 44
/** A macOS window button's frame (14×16pt); `trafficLightPosition` places the
 *  frames' top-left corner, so `y` is the gap above them. */
const TRAFFIC_LIGHT_HEIGHT = 16
/** The lights' centre on the band's: (44 − 16) / 2 = 14. */
const TRAFFIC_LIGHTS = { x: 14, y: (TITLE_BAND_HEIGHT - TRAFFIC_LIGHT_HEIGHT) / 2 }

function createWindow({ show = true }: { show?: boolean } = {}): BrowserWindow {
  const liquid = wantsLiquidGlass()
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show,
    // No title bar on macOS: the traffic lights sit in the sidebar's top band
    // and the tab strip is the window's handle (docs/ui-system.md, Window).
    // The lights are centred on that band (TRAFFIC_LIGHTS).
    // On macOS the window is glass (after MonoCode's): transparent, with the
    // system's blur of what is behind it, which the shell's ground tints
    // (index.css, Window). Elsewhere the ground is opaque.
    // On macOS 26 and later the glass is the system's liquid glass instead
    // (`liquid-glass.ts`), which wants a transparent window and no vibrancy.
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: TRAFFIC_LIGHTS,
          backgroundColor: '#00000000',
          ...(liquid
            ? { transparent: true }
            : { vibrancy: 'under-window' as const, visualEffectState: 'active' as const }),
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  mainWindow = win
  mdxDocumentReady = trackMdxDocument(win.webContents, (retireDocument) => {
    if (mainWindow === win) invalidateMdxDiagnostics(retireDocument)
  })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  // Pin authorization to the intended application document, never to a URL
  // supplied by an IPC sender.
  mainEntryDocument = devUrl || pathToFileURL(join(__dirname, '../renderer/index.html')).href
  if (appFrameLeases !== null) {
    const stopTracking = trackAppFrameDocuments({
      contents: win.webContents,
      window: win,
      leases: appFrameLeases,
      tokenFromUrl: (url) => {
        try {
          const parsed = new URL(url)
          return parsed.protocol === 'holi-app:'
            ? (appLeaseFromHost(parsed.hostname)?.token ?? null)
            : null
        } catch {
          return null
        }
      },
    })
    win.webContents.once('destroyed', stopTracking)
  }
  if (liquid) applyLiquidGlass(win)
  win.on('closed', () => {
    if (mainWindow !== win) return
    mainWindow = null
    mdxDocumentReady = () => false
    invalidateMdxDiagnostics()
  })
  // The window's console joins main's in the Logs tab.
  win.webContents.on('console-message', (details) =>
    appLog.write({
      source: 'renderer',
      level: rendererLevel(details.level),
      text: details.message,
    }),
  )
  // Fullscreen hides the traffic lights, so the sidebar's band for them goes.
  const sendFullScreen = () => win.webContents.send('window:fullscreen', win.isFullScreen())
  win.on('enter-full-screen', sendFullScreen)
  win.on('leave-full-screen', sendFullScreen)
  win.webContents.on('did-finish-load', sendFullScreen)
  // DOM visibility alone is not a reliable signal for a window created hidden
  // at login. The ready-update prompt uses the real native window state.
  const sendVisibility = () => win.webContents.send('window:visible', win.isVisible())
  win.on('show', sendVisibility)
  win.on('hide', sendVisibility)

  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  // After the load, so the guard knows what "the app" is. A drop the renderer
  // does not claim is a navigation, and Electron answers a navigation with a
  // window — see window-guard.ts.
  guardNavigation(
    win,
    devUrl ?? pathToFileURL(join(__dirname, '../renderer/index.html')).href,
    (url) => {
      void shell.openExternal(url)
    },
    FRAME_SCHEMES,
    FRAME_ORIGINS,
    (url, current) => openCommunityLink(win, url, current),
  )
  // A reload is a new page, which has not landed its vault yet.
  win.webContents.on('did-navigate', () => {
    if (openTarget === win.webContents) openTarget = null
  })
  return win
}

async function main(): Promise<void> {
  // The login shell's PATH, for every tool Holi starts (`main/bin.ts`). Read
  // while the app gets ready and awaited before anything can start an agent.
  const loginPath = loadLoginPath()
  app.on('second-instance', (_event, argv) => {
    // A link clicked on Windows or Linux launches Holi again with the link in
    // argv; `openLink` brings the window forward itself.
    const link = holiLinkInArgv(argv)
    if (link !== null) return takeLink(link)
    // Someone tried to launch Holi again: show them the one they have, or a new
    // one when they closed it and Holi stayed on in the tray. Before `main()`
    // has a window there is nothing to bring forward: the launch is opening one.
    showWindow?.()
  })

  await app.whenReady()

  // Electron does not consistently use the app icon for an unpackaged process.
  // Packaged builds use electron-builder's generated native bundle icon.
  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    app.dock.setIcon(nativeImage.createFromPath(join(app.getAppPath(), 'build/icon.png')))
  }

  // After whenReady: the keychain is not available before it.
  const session = await (demo?.session() ?? createSession())
  // The GitHub accounts behind commit emails, shared by the activity feed and
  // a task mention's author.
  const commitAuthors = createCommitAuthors((remote) => session.api.commitAccounts(remote))
  // One app-owned handle; never construct a separate trust store per renderer request.
  const mdxTrust = createMdxTrustStore(join(app.getPath('userData'), 'mdx-trust.json'))
  const mdxConsent = createMdxConsentStore(join(app.getPath('userData'), 'mdx-consent.json'))
  const mdxAdmission = createMdxAdmission()
  const mdxExecutionHost = createMdxExecutionHost(() => mainWindow)
  const mdxCompiler = createMdxResources(join(app.getAppPath(), 'out/mdx-compiler'))
  session.onGenerationChange(() => mdxCompiler.invalidate())
  app.on('will-quit', () => {
    closeMdxDiagnostics()
    void mdxExecutionHost.close()
    mdxCompiler.close()
  })
  const userDataDir = app.getPath('userData')
  const registry = new VaultRegistry(join(app.getPath('userData'), 'vaults.json'))

  const send = (channel: string, payload: unknown) => mainWindow?.webContents.send(channel, payload)
  const publishSnapshot = createSnapshotPublication()

  // What Holi does in the background, for the bottom panel's Output
  // (docs/features/status-bar.md). Kept from launch, so it holds what
  // happened before the panel was ever opened.
  const activity = createActivityLog({ onEntry: (entry) => send('activity:entry', entry) })
  pushLog = (entry) => send('logs:entry', entry)
  activity.write({ channel: 'app', message: `Holi ${app.getVersion()} started`, global: true })
  // The bottom panel's shells. `binDir` is read lazily: the `holi` command is
  // installed below, long before anyone opens a terminal.
  const terminals = createTerminals({
    send: (event) => send(`terminal:${event.kind}`, event),
    runtime: (remote) => host.get(remote),
    binDir: () => binDir,
  })

  const bridgeEnv = createBridgeEnv()
  /** Runtime plugin work starts only after the router's seed/open/reconcile sequence. */
  const pluginReady = new WeakSet<object>()
  /** remote → the undo of what the open vault's env file carries. */
  const vaultEnv = new Map<string, () => void>()
  /**
   * What an open vault's `bridge.local.env` carries: the bridge's port and
   * the vault's standing token (the same one git's hooks in the clone use).
   * Called at open; `bridge` exists long before any vault can open.
   */
  const contributeVaultEnv = (remote: string): (() => void) => {
    const undo: Array<() => void> = []
    const bridgePort = bridge.port()
    if (bridgePort !== null) {
      undo.push(
        bridgeEnv.contribute(remote, {
          HOLI_BRIDGE_PORT: String(bridgePort),
          HOLI_BRIDGE_TOKEN: bridge.tokenForVault(remote),
        }),
      )
    }
    return () => undo.forEach((u) => u())
  }

  /**
   * A native notification kept off a Holi that has focus: Holi's banners never
   * cover Holi. A click brings the window forward before `onClick` acts. The
   * plugins' `notify` and the sync alert both come through here.
   */
  const notifyUnfocused = (notice: NativeNotice): boolean => {
    if (BrowserWindow.getFocusedWindow() !== null) return false
    showNotification({
      ...notice,
      onClick: () => {
        openWindow()
        notice.onClick?.()
      },
    })
    return true
  }

  /** Plugin events, both ways, over the one window. */
  const eventsDeps: PluginEventsDeps = {
    send,
    listen: (channel, handler) =>
      listenForPluginMessages(channel, handler, authorizeApplicationSender),
    liveRemote: () => plugins.displayed(),
  }
  const mdxEvents = pluginEvents(eventsDeps, MDX_RESOURCE_EVENTS)
  const notifyMdxResourcesChanged = (remote: string) => {
    if (!mdxDocumentReady() || mdxAdmission.isPaused() || !mainWindow || mainWindow.isDestroyed())
      return
    try {
      const contents = mainWindow.webContents
      if (
        isApplicationSender(
          { sender: contents, senderFrame: contents.mainFrame },
          contents,
          mainEntryDocument,
        )
      )
        mdxEvents.emit(remote, 'changed', null)
    } catch {
      // The application document can disappear independently of a completed store write.
    }
  }

  // Every capability, from every door. Created ahead of the vault host so
  // the plugin host can register into it; `host` and `rootFor` are read
  // lazily.
  const capabilities = createCapabilityRegistry()
  const appFrames = createAppFrameLeases()
  appFrameLeases = appFrames
  const plugins = createPluginHost({
    plugins: MAIN_PLUGINS,
    registry: capabilities,
    userData: userDataDir,
    coreSeeds: CORE_SEEDS,
    release: app.getVersion(),
    active: () => host.active(),
    rootFor: (remote) => rootFor(remote),
    events: eventsDeps,
    // `capabilityHost` is built below, long before any vault opens.
    openAppDoor: (opener, remote) => capabilityHost.openAppDoor(opener, remote),
    appFrames,
    // The bridge and the `holi` command exist before any vault can open.
    route: (path, route, remote) => bridge.route(path, route, remote),
    privateRoute: (path, handler, signal) => bridge.privateRoute(path, handler, signal),
    binDir: (remote) => vaultCli.forRemote(remote),
    githubToken: () => session.token(),
    frameOrigin: acquireFrameOrigin,
    // One plugin's main side calling another's, at the UI door its renderer
    // would use. `capabilityHost` is built below, before any vault opens.
    call: async (remote, name, params, beforeInvoke, finalization) =>
      (
        await capabilityHost.dispatch(
          { door: 'ui', remote, name, params, beforeInvoke },
          finalization,
        )
      ).value,
    activity: activity.write,
    // A plugin's notification is the reminders' kind, kept off a Holi that
    // has focus. A click brings the window forward before the plugin acts.
    focused: () => BrowserWindow.getFocusedWindow() !== null,
    window: () => (mainWindow === null || mainWindow.isDestroyed() ? null : mainWindow),
    notify: notifyUnfocused,
    navigate: (plugin, remote, name, payload) => {
      const request = { remote, plugin, name, payload }
      const win = openWindow()
      heldOpenIntents.send(
        { channel: 'vault:navigate', ...request },
        win !== null && openTarget === win.webContents && !win.isDestroyed(),
        (intent) => {
          if (win !== null) sendOpenIntent(win.webContents, intent)
        },
      )
    },
    background: {
      registered: async () =>
        (await registry.list()).map((e) => ({ remote: e.remote, root: e.path })),
      scan: async (root) => scanVault(root, await plugins.scanClaimsFor(root)),
      open: (remote, path) => showPath(remote, path),
      viewerLogin: () => session.viewer?.login ?? null,
      notify: (notice) => showNotification(notice),
      // The tray is the way back in (Open Holi) and the way out (Quit, since
      // ⌘W is not) for as long as something runs in the background.
      onChange: (whys) => {
        inBackground = whys
        if (whys.length === 0) {
          tray?.destroy()
          tray = null
        } else if (tray === null) {
          tray = createTray({ openWindow: () => openWindow(), tooltip: whys.join('; ') })
        } else {
          tray.setToolTip(whys.join('; '))
        }
      },
    },
  })

  const subscriptions = createSubscriptions(join(app.getPath('userData'), 'subscriptions.json'))
  const host = createVaultHost({
    registry,
    // Do not initialise vault tools or agent sessions until the login shell's
    // PATH has settled. This promise is started at launch; the window is not
    // held behind it.
    beforeOpen: () => loginPath,
    prepareClone: async (remote) => {
      const entry = (await registry.list()).find((candidate) => candidate.remote === remote)
      if (!entry) throw new Error(`no such vault: ${remote}`)
      await prepareManagedClone(entry.path)
      await plugins.seed(entry.path)
    },
    // A GETTER, not a string. Read lazily on every git operation, so a sign-out
    // takes effect on the next pull rather than the next restart.
    gitDeps: { token: () => session.token() },
    commitProvenance: (remote, _root) =>
      createManagedCommitProvenance({
        file: join(userDataDir, 'managed-commit-provenance.json'),
        remote,
        identity: () => {
          const accountId = session.viewer?.accountId
          return accountId !== undefined && accountId > 0
            ? { accountId, generation: session.generation }
            : null
        },
        subscribed: () => subscriptions.hasExplicit(remote),
        subscribedNow: () => subscriptions.hasExplicitNow(remote),
      }),
    claims: (root) => plugins.scanClaimsFor(root),
    onSnapshot: (remote, snapshot, force) => {
      const runtime = gate.capture(remote)
      if (runtime === null) return
      // Estimate on every attempt so suppressed sends do not remove diagnostic serialization work.
      const estimatedBytes = snapshotProfileEnabled
        ? Buffer.byteLength(JSON.stringify({ remote, snapshot }))
        : 0
      const publishStarted = snapshotProfileEnabled ? performance.now() : null
      let published = true
      if (snapshotCandidateEnabled()) {
        const recipient =
          mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()
            ? mainWindow.webContents
            : null
        published = publishSnapshot(runtime, recipient, snapshot, force === true, () => {
          recipient!.send('vault:snapshot', { remote, snapshot })
        })
      } else send('vault:snapshot', { remote, snapshot })
      if (published && publishStarted !== null)
        recordSnapshotMetric('publications', performance.now() - publishStarted, estimatedBytes)
      // Host startup snapshots arrive before the router has seeded and
      // reconciled plugins. The router's `opened` callback supplies the initial
      // snapshot after that sequence; later snapshots handle hand edits.
      if (!pluginReady.has(runtime)) return
      // A hand edit to the settings files arrives this way too: what runs
      // follows it now, not at the next open. When it changed which plugins
      // claim files, that scan used the old claims: scan again with the new
      // ones.
      const invalidateStarted = snapshotProfileEnabled ? performance.now() : null
      plugins.invalidate(remote)
      if (invalidateStarted !== null)
        recordSnapshotMetric('invalidations', performance.now() - invalidateStarted)
      const reconcileStarted = snapshotProfileEnabled ? performance.now() : null
      const active = runtime
      void plugins
        .reconcile(active, 'snapshot')
        .finally(() => {
          if (reconcileStarted !== null)
            recordSnapshotMetric('reconciliations', performance.now() - reconcileStarted)
        })
        .then(async () => {
          if (!gate.isCurrent(remote, active)) return
          // What the started plugins read off the files: file triggers, tasks'
          // due moments. A delayed reconcile from the former selection must not
          // feed its snapshot into whichever vault became selected meanwhile.
          const callbackStarted = snapshotProfileEnabled ? performance.now() : null
          plugins.snapshot(remote, snapshot)
          if (callbackStarted !== null)
            recordSnapshotMetric('pluginSnapshots', performance.now() - callbackStarted)
          const claims = await plugins.scanClaimsFor(active.root)
          if (!gate.isCurrent(remote, active)) return
          const now = new Set(claims.map((c) => c.plugin))
          const was = Object.keys(snapshot.claimed)
          if (was.length !== now.size || was.some((id) => !now.has(id))) {
            void active.refresh().catch((err) => console.error('[vault] rescan:', err))
          }
        })
        .catch((err) => console.error('[plugins] snapshot reconcile failed:', err))
    },
    onSyncState: (remote, state) => gate.run(remote, () => send('vault:sync', { remote, state })),
    // Sync that keeps failing says so outside Holi too; inside, the activity
    // log's error line marks the Output (docs/features/vaults-sync.md).
    onSyncFailing: (remote, text) =>
      gate.run(
        remote,
        () =>
          void notifyUnfocused({ title: `${remote}: sync is failing`, body: scrubSecrets(text) }),
      ),
    // How everything inside the vault reaches us: its `bridge.local.env`,
    // with what each part of Holi contributes while the vault is open. Made
    // at open, so the file names this run's ports, which move on restart.
    bridgeEnv: {
      attach: async (remote, root) => {
        vaultEnv.get(remote)?.()
        vaultEnv.set(remote, contributeVaultEnv(remote))
        await bridgeEnv.attach(remote, root)
      },
      detach: async (remote) => {
        vaultEnv.get(remote)?.()
        vaultEnv.delete(remote)
        await bridgeEnv.detach(remote)
      },
    },
    // The large-file gate's held-back set (empty clears the callout). Pushed
    // every commit tick and once at open, so a vault switch resets it.
    onHeldBack: (remote, files) =>
      gate.run(remote, () => send('vault:heldback', { remote, files })),
    onCommitted: (remote, paths) =>
      gate.run(remote, () => send('vault:committed', { remote, paths })),
    activity: activity.write,
    // A merge (a pull, or a reconcile landing) is the only way a teammate's
    // comment or task arrives, so it is where a mention of the person signed
    // in is found and handed to the plugins (the agent's inbox). Best-effort:
    // a mention missed is still in the comments panel or the task.
    onPulled: ({ remote, root }, { from, to }) => {
      const runtime = gate.capture(remote)
      if (!runtime) return
      const viewer = session.viewer
      const generation = session.generation
      const login = viewer?.login
      if (!login) return
      // Each source on its own: a task that cannot be read loses no comment.
      const found = <T>(what: string, search: Promise<T[]>): Promise<T[]> =>
        search.catch((err: unknown) => {
          console.error(`[${what}] mentions after pull:`, err)
          return []
        })
      // A task's author as the activity feed shows them: their GitHub login,
      // asking GitHub when it is not known yet. Null offline or for no match.
      const accountOf = async (sha: string, email: string): Promise<string | null> => {
        if (session.generation !== generation) return null
        const known = commitAuthors.identify(remote, sha, email)
        if (known !== null || session.token() === null) return known?.login ?? null
        await commitAuthors.learn(remote, [{ sha, email }])
        if (session.generation !== generation) return null
        return commitAuthors.identify(remote, sha, email)?.login ?? null
      }
      void Promise.all([
        found('comments', pulledMentions(root, from, to, login)),
        found('tasks', pulledTaskMentions(root, from, to, login, accountOf)),
      ]).then(([comments, tasks]) => {
        if (session.generation !== generation || !gate.isCurrent(remote, runtime)) return
        plugins.mentioned(remote, [
          ...comments.map(({ notePath, mention }) => ({
            kind: 'comment' as const,
            path: notePath,
            ...mention,
          })),
          ...tasks.map((task) => ({ kind: 'task' as const, ...task })),
        ])
      })
    },
    // What plugins run in the vault stops here, the only place that still
    // holds the vault they ran in. The panel's shells were started in its
    // clone too, and stop with it.
    onLeave: async (remote) => {
      await plugins.stop(remote)
      await terminals.closeRemote(remote)
      if (plugins.displayed() === remote) plugins.setDisplayed(null)
    },
  })

  const gate = createRuntimeGate({
    get: (remote) => host.get(remote),
  })

  // Electron 43's protocol Request has no `webContentsId`. Capture the native
  // requester in webRequest before Chromium hands the URL to protocol.handle.
  // Ambiguous concurrent identical URLs fail closed instead of selecting a
  // window by guesswork.
  const windowForAppRequest = createNativeRequestWindows({
    webRequest: electronSession.defaultSession.webRequest,
    contentsForId: (id) => webContents.fromId(id),
    windowForContents: (contents) => BrowserWindow.fromWebContents(contents),
  })

  // Serve every scheme. A plugin's answers 404 while the open vault has it off.
  for (const entry of SCHEMES) {
    protocol.handle(
      entry.scheme.scheme,
      serveScheme(entry, {
        active: () => host.active(),
        runs: async (owner, root) => (await plugins.enabled(root)).has(owner),
        appFrames,
        windowForRequest: windowForAppRequest,
        frameForRequest: windowForAppRequest.frameForRequest,
      }),
    )
  }

  // What the renderer reports the person is looking at: capabilities and the
  // router both read it.
  const uiReports = createUiReports()

  /**
   * Geolocation is refused outright. Electron answers it through Google's
   * network location service, which needs an API key and does not answer on
   * macOS, so a request would hang until the page's timeout. Refused, it fails
   * at once and an app can offer a place search instead. Every other
   * permission keeps Electron's answer.
   */
  electronSession.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission !== 'geolocation')
  })
  /**
   * `getDisplayMedia`, which Electron refuses unless a handler answers it. The
   * asker is Holi's own document: the Meetings tab recording the meeting's
   * sound (`plugins/transcribe/renderer/audio/capture.ts`). A frame's request
   * (a vault app's, whose origin is opaque) is refused, so only a top-level
   * document is answered. It shares the main screen, with the system's sound
   * when audio was asked for.
   */
  electronSession.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    // No streams is how Electron is told no: `{}` throws when video was asked
    // for. The typings do not say so.
    const refuse = (): void => (callback as unknown as (streams: null) => void)(null)
    if (request.frame === null || request.frame.parent !== null) return refuse()
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then(([screen]) => {
        if (screen === undefined) return refuse()
        callback({ video: screen, ...(request.audioRequested ? { audio: 'loopback' } : {}) })
      })
      // On macOS: Holi has not been allowed Screen & System Audio Recording.
      .catch(refuse)
  })
  // Settings' member list reads the same cache as an app and the agent.
  const members = createMembersCache((remote) => session.api.collaborators(remote))
  /**
   * The clone the caller's vault lives in.
   *
   * Resolved from the **caller's remote**, not from `host.active()`: an
   * agent session outlives a vault switch, and a `git commit` in one clone fires
   * that clone's hook whatever Holi is showing. Resolving by what is on screen
   * would run the pre-commit transforms against the wrong repository.
   *
   * The registry is the source, so a vault that is not currently open still
   * resolves: its clone is on disk either way, and its git hook can fire.
   */
  const rootFor = async (remote: string): Promise<string | null> => {
    return (
      host.get(remote)?.root ??
      (await registry.list()).find((e) => e.remote === remote)?.path ??
      null
    )
  }

  /**
   * Show a vault path in a tab: a clicked reminder's task, `holi docs open`, a
   * Holi link. Brings the window forward and hands the path to the renderer,
   * which owns the vault switch (so `activeRemoteAtom` stays truthful). The
   * window may be gone entirely (tray-resident), so recreate it; either way the
   * open waits until a renderer has landed its vault (`openTarget`), or the
   * push arrives before anything can hear it, or under the vault's Home.
   * Returns the window it was shown in.
   *
   * `focus: false` (`holi docs screenshot`) shows the window without taking
   * focus, and the renderer opens the tab without moving the caret into it:
   * the person may be typing to the agent that asked. A minimised window is
   * still restored, since there is no restoring one without focus and a
   * minimised page does not draw.
   */
  const showPath = (
    remote: string,
    path: string,
    { heading, focus = true, kind }: { heading?: string; focus?: boolean; kind?: 'directory' } = {},
  ): BrowserWindow => {
    const request: OpenRequest = { remote, path }
    if (kind !== undefined) request.kind = kind
    if (heading !== undefined) request.heading = heading
    if (!focus) request.focus = false
    let win = mainWindow
    if (win === null || win.isDestroyed()) {
      win = createWindow({ show: focus })
      win.on('focus', () => host.active()?.onFocus())
      if (!focus) win.showInactive()
    } else if (focus) {
      bringForward(win)
    } else {
      if (win.isMinimized()) win.restore()
      win.showInactive()
    }
    heldOpenIntents.send(
      { channel: 'vault:open', ...request },
      openTarget !== null && !openTarget.isDestroyed(),
      (intent) => {
        if (openTarget !== null) sendOpenIntent(openTarget, intent)
      },
    )
    return win
  }
  /** Who waits for a window's renderer to take opens (`openReadyIn`). */
  const readyWaiters: { contents: Electron.WebContents; resolve: () => void }[] = []
  ipcMain.on('vault:open-ready', (event) => {
    if (!authorizeApplicationSender(event)) return
    openTarget = event.sender
    heldOpenIntents.drain((intent) => sendOpenIntent(event.sender, intent))
    for (const w of readyWaiters.filter((w) => w.contents === event.sender)) {
      readyWaiters.splice(readyWaiters.indexOf(w), 1)
      w.resolve()
    }
  })
  /** Settles once `win`'s renderer has taken the opens main held for it, so
   *  what is asked of it next (`vault:locate`) comes after them. */
  const openReadyIn = (win: BrowserWindow): Promise<void> =>
    openTarget === win.webContents
      ? Promise.resolve()
      : new Promise((resolve) => {
          readyWaiters.push({ contents: win.webContents, resolve })
          // A window closed first never sends it; the ask is then refused.
          win.webContents.once('destroyed', () => {
            const i = readyWaiters.findIndex((w) => w.resolve === resolve)
            if (i >= 0) readyWaiters.splice(i, 1)
            resolve()
          })
        })

  /**
   * A Holi link from outside, untrusted: its shape is checked by
   * `parseHoliLink`, then the vault must be one this machine has cloned and the
   * file one that is in it. Anything else is said in a dialog and opens
   * nothing. A link only ever opens a tab: it runs nothing.
   */
  const checkAndOpenHoliLink = (url: string) =>
    openCheckedHoliLink(url, {
      vaults: () => registry.list(),
      showPath: (remote, path, options) => showPath(remote, path, options),
    })
  const openHoliLink = async (url: string): Promise<void> => {
    const result = await checkAndOpenHoliLink(url)
    if (result.ok) return
    // A sheet on a minimised or tray-hidden window is a dialog nobody sees, so
    // bring the window forward first; with no window the dialog stands alone.
    const options = {
      type: 'info' as const,
      message: result.message,
      detail: result.detail,
      buttons: ['OK'],
    }
    const win = mainWindow
    if (win === null || win.isDestroyed()) return void dialog.showMessageBox(options)
    bringForward(win)
    void dialog.showMessageBox(win, options)
  }
  const openPastedHoliLink = (url: string) => checkAndOpenHoliLink(url)

  /** `holi docs open` and `holi docs screenshot` show a path only in the vault
   *  Holi has open (`requireOpen`), asked again here since a switch can land
   *  between the check and the show. */
  const showInActive = (remote: string, path: string, focus: boolean): BrowserWindow => {
    if (host.get(remote) === null) throw vaultNotOpen()
    return showPath(remote, path, { focus })
  }
  /** One screenshot at a time, open and capture together: a second one's tab
   *  would take the screen from the first while it waits to settle. */
  let screenshots: Promise<unknown> = Promise.resolve()

  /** One skills update at a time, asked for or run on open: both write the
   *  vault's skills and its seed state. */
  let skillsQueue: Promise<unknown> = Promise.resolve()
  const skillsExclusive = <T>(job: () => Promise<T>): Promise<T> => {
    const run = skillsQueue.then(job, job)
    skillsQueue = run.catch(() => {})
    return run
  }
  /** An update's report as the renderer and the CLI are told it. */
  const skillsUpdated = async (root: string, report: UpdateReport): Promise<SkillsUpdated> => ({
    summary: describeUpdate(report, false),
    changed: changedBy(report),
    conflicts:
      report.conflicts.length === 0
        ? null
        : {
            prompt: await updateConflictPrompt(root, report.conflicts),
            summary: describeUpdate(report, true),
          },
  })
  /**
   * A vault that asks for its skills to update on open gets that once the open
   * is through and its first pull has caught up; what it changed is pushed to
   * the renderer, which only shows it.
   */
  const updateSkillsOnOpen = (remote: string): void => {
    const vault = host.get(remote)
    if (vault === null) return
    pluginReady.add(vault)
    plugins.snapshot(remote, vault.snapshot())
    const stillOpen = (): boolean => host.get(remote) === vault
    void updateOnOpen({
      root: vault.root,
      release: app.getVersion(),
      caughtUp: () => vault.caughtUp(),
      stillOpen,
      wanted: async () => (await readVaultSettings(vault.root)).autoUpdateSkills,
      contributions: () => plugins.contributions(vault.root),
      exclusive: skillsExclusive,
    })
      .then(async (report) => {
        if (report === null || !stillOpen()) return
        const updated = await skillsUpdated(vault.root, report)
        if (updated.changed.length === 0 && updated.conflicts === null) return
        send('vault:skills', { remote, ...updated })
      })
      .catch((err) => console.error('[skills] update on open failed:', err))
  }

  // What a vault app and the agent can ask for: core's capabilities, then
  // each feature's, under the namespaces each owns. A feature's table closes
  // over what it needs from the running app.
  const vaultCaps = vaultCapabilities({
    open: (remote, path) => void showInActive(remote, path, true),
    // Opened the same way first, so what is captured is what the person sees,
    // but without taking focus from whatever they are doing.
    screenshot: (remote, path) => {
      const run = () => {
        const win = showInActive(remote, path, false)
        return captureTab(win, path, openReadyIn(win), authorizeApplicationSender)
      }
      const shot = screenshots.then(run, run)
      screenshots = shot.catch(() => {})
      return shot
    },
    // `holi skills update` and the palette's Update skills: bring this
    // release's skills and hooks to a vault. A conflict is answered with the
    // first turn of a session that would resolve it, which the renderer
    // starts through the agent service.
    skillsStatus: async (remote) => {
      const root = await rootFor(remote)
      if (root === null) throw new CapabilityError('UNAVAILABLE', 'No vault is open.')
      const [pending, state, settings] = await Promise.all([
        pendingShipped(root, await plugins.contributions(root)),
        readSeedState(root),
        readVaultSettings(root),
      ])
      return { pending, release: state.release ?? null, autoUpdate: settings.autoUpdateSkills }
    },
    updateSkills: async (remote) => {
      const root = await rootFor(remote)
      if (root === null) throw new CapabilityError('UNAVAILABLE', 'No vault is open.')
      const report = await skillsExclusive(async () =>
        updateShipped(root, await plugins.contributions(root), { release: app.getVersion() }),
      )
      return skillsUpdated(root, report)
    },
  })
  capabilities.register(VAULT_NAMESPACES, vaultCaps)
  capabilities.register(['logs'], logsCapabilities(activity))
  // Comment threads on notes, for the agent: written as the signed-in person.
  capabilities.register(
    COMMENT_NAMESPACES,
    commentCapabilities({ login: () => session.viewer?.login ?? null }),
  )
  // The one way every door runs a capability: the renderer's UI door (the
  // router) and the agent's `holi` CLI (the bridge server, below).
  const capabilityHost = createCapabilityHost({
    registry: capabilities,
    rootFor,
    get: (remote) => host.get(remote),
    core: createCoreServices({
      get: (remote) => host.get(remote),
      members,
      reports: uiReports,
    }),
    // A plugin being turned off keeps its capabilities until its disposer is
    // done, so what it finishes on the way out still reaches it.
    pluginEnabled: async (plugin, root, allowDrain) =>
      (await plugins.serving(root, allowDrain)).has(plugin),
    claims: (root) => plugins.scanClaimsFor(root),
  })
  const dispatch = capabilityHost.dispatch
  openCommunityLink = (win, url, sourceCurrent) => {
    const active = host.active()
    const current = () =>
      active !== null &&
      host.active() === active &&
      mainWindow === win &&
      !win.isDestroyed() &&
      sourceCurrent()
    if (!current()) return
    if (!/^https?:/.test(url)) {
      void shell.openExternal(url)
      return
    }
    void (async () => {
      const names = await capabilityHost.names(active!.remote, 'ui')
      if (!current()) return
      if (!names.includes('browser.open')) {
        await shell.openExternal(url)
        return
      }
      await dispatch({
        door: 'ui',
        remote: active!.remote,
        name: 'browser.open',
        params: { url },
        beforeInvoke: async () => {
          if (!current())
            throw new CapabilityError('UNAVAILABLE', 'The source frame is no longer active.')
        },
      })
    })().catch(() => {
      if (current())
        activity.write({
          channel: 'plugins',
          level: 'error',
          message: 'Could not open the link in Holi’s browser.',
        })
    })
  }

  // The vault's own `.pre-commit-config.yaml`: who allowed it, and its runs.
  const preCommit = createVaultPreCommit({ file: join(userDataDir, 'pre-commit-allowed.json') })

  // Updating Holi itself. Installing is a quit, so it runs the quit's confirm
  // and teardown first and then lets the updater's own quit through.
  /** The update's state as the log last heard it, so a check that finds
   *  nothing every few hours is not a line each time. */
  let loggedUpdate = ''
  const updater: Updater = createUpdater({
    send: (status) => {
      send('updates:status', status)
      const line =
        status.lastError !== null
          ? `error:${status.lastError}`
          : status.state === 'available' || status.state === 'ready'
            ? `${status.state}:${status.availableVersion ?? ''}`
            : ''
      if (line !== '' && line !== loggedUpdate) {
        activity.write(
          status.lastError !== null
            ? {
                channel: 'app',
                global: true,
                level: 'warn',
                message: 'Update check failed',
                detail: status.lastError,
              }
            : {
                channel: 'app',
                global: true,
                message:
                  status.state === 'ready'
                    ? `Holi ${status.availableVersion ?? ''} is ready to install`
                    : `Holi ${status.availableVersion ?? ''} is available`,
              },
        )
      }
      loggedUpdate = line
    },
    beforeInstall: prepareQuit,
    // The vault, plugins and terminals are already stopped and `quitting` is
    // set, so staying open would leave a window with nothing behind it: say
    // why, then finish the exit. The next launch offers the update again.
    installFailed: (message) => {
      console.error('[updates] install failed after teardown:', message)
      const options: Electron.MessageBoxOptions = {
        type: 'error',
        buttons: ['Close Holi'],
        message: 'The update could not be installed',
        detail: `${message}\n\nHoli will close. Open it again to keep working; the update will be offered again.`,
      }
      const shown =
        mainWindow === null
          ? dialog.showMessageBox(options)
          : dialog.showMessageBox(mainWindow, options)
      void shown.catch(() => undefined).finally(() => app.quit())
    },
  })

  const router = createRouter({
    userData: app.getPath('userData'),
    openPastedHoliLink,
    updates: updater,
    activity,
    logs: appLog,
    terminals,
    releaseNotes: createReleaseNotes({ fetch: (url, init) => net.fetch(url, init) }),
    loginItem: {
      get: () => app.getLoginItemSettings().openAtLogin,
      set: (open) => app.setLoginItemSettings({ openAtLogin: open }),
    },
    capabilities: capabilityHost,
    preCommit,
    seed: (root) => plugins.seed(root),
    plugins,
    opened: updateSkillsOnOpen,
    members,
    commitAuthors,
    // GitHub named more of the feed's people: the activity popover reads again.
    onCommitAuthors: (remote) => gate.run(remote, () => send('vault:authors', { remote })),
    reportUi: (remote, report) => {
      uiReports.set(remote, report)
      plugins.report(remote, report)
    },
    registry,
    session,
    mdxTrust,
    mdxConsent,
    mdxCompiler,
    mdxExecutionHost,
    showPath: (remote, path, options) => {
      showPath(remote, path, options)
    },
    mdxApplicationReady: () => mdxDocumentReady() && !mdxAdmission.isPaused(),
    onMdxResourcesChanged: notifyMdxResourcesChanged,
    onMdxExecutionFocused: (remote, reference) => {
      if (!mdxDocumentReady() || mdxAdmission.isPaused() || !mainWindow || mainWindow.isDestroyed())
        return
      mdxEvents.emit(remote, 'focused', reference)
    },
    onMdxDiagnosticsInvalidate: (invalidate) => {
      invalidateMdxDiagnostics = invalidate
    },
    onMdxDiagnosticsClose: (close) => {
      closeMdxDiagnostics = close
    },
    host,
    vaultRoot: vaultRoot(),
    openExternal: async (url) => {
      await shell.openExternal(url)
    },
    trashItem: async (path) => {
      const { shell } = await import('electron')
      await shell.trashItem(path)
    },
    showItemInFolder: (path) => {
      void import('electron').then(({ shell }) => shell.showItemInFolder(path))
    },
  })

  registerIpc({
    router,
    rootFor: (remote) => rootFor(remote),
    authorizeSender: authorizeApplicationSender,
  })
  ipcMain.handle('window:is-visible', (event) => {
    if (!authorizeApplicationSender(event)) throw unauthorizedApplicationSender()
    return mainWindow!.isVisible()
  })

  const holiCliPath = await installHoliCli(app.getPath('userData'))
  await installNodeFallback(app.getPath('userData'), process.execPath)

  // The bridge: what runs inside a vault (the `holi` command, the agent's
  // hooks, git's hook and merge driver) reaching this Holi on loopback.
  const targetResolver = createCliTargetResolver(registry, async (remote, root) => {
    const runtime = host.get(remote)
    if (runtime === null) return false
    const path = await realpath(runtime.root).catch(() => null)
    return host.get(remote) === runtime && path === root
  })
  let cliEndpoint: CliEndpoint | null = null
  const bridge = createBridgeServer({
    cli: {
      dispatch,
      commands: (remote) =>
        remote === undefined ? capabilities.commands() : capabilities.commands(remote),
      rootFor,
      machine: {
        token: () => cliEndpoint?.token ?? '',
        listVaults: () => targetResolver.list(),
        resolveTarget: async (selector, cwd) => {
          const target = await targetResolver.resolve(selector, cwd)
          return target === null
            ? null
            : {
                remote: target.entry.remote,
                root: target.entry.path,
                live: target.live,
              }
        },
      },
    },
  })
  registerGitRoutes(bridge, {
    rootFor,
    claims: (root) => plugins.scanClaimsFor(root),
    transforms: (root) => plugins.transformsFor(root),
    preCommit,
    // The agent's `agent.message`, through the one dispatch: refused as no
    // such method in a vault that has the agent off.
    tellSession: (remote, job, text) =>
      dispatch({ door: 'ui', remote, name: 'agent.message', params: { session: job, text } }),
  })
  await bridge.start(demo?.bridgePort ?? 0)
  try {
    const port = bridge.port()
    if (port === null) throw new Error('CLI bridge did not bind a port')
    cliEndpoint = await publishCliEndpoint(join(app.getPath('userData'), 'cli-endpoint.json'), port)
  } catch (error) {
    await bridge.stop().catch(() => {})
    throw error
  }
  const vaultCli = createVaultCliInstallations(app.getPath('userData'), bridge, process.execPath)
  const binDir = dirname(holiCliPath)

  // Warm every existing managed clone only after bridge, CLI and login PATH are
  // ready. Keep this serial and isolate failures so one broken clone cannot
  // prevent the remaining registered vaults from starting.
  const vaultStartup = loginPath
    .then(async () => {
      const entries = await registry.list()
      await startRegisteredVaults(
        entries,
        async (remote) => {
          const entry = entries.find((candidate) => candidate.remote === remote)
          if (entry === undefined) return
          await host.withRuntime(
            remote,
            async (coldStart) => {
              if (coldStart) await prepareManagedClone(entry.path)
              await plugins.seed(entry.path)
            },
            (runtime) => plugins.reconcile(runtime, 'open'),
          )
          updateSkillsOnOpen(remote)
        },
        (remote, error) => console.error(`[vault] startup failed for ${remote}:`, error),
      )
    })
    .catch((error) => console.error('[vault] startup registry failed:', error))

  // Opened at login, Holi starts out of sight: the window loads (so the
  // vault opens) without showing, until the dock or the tray's Open Holi.
  const atLogin = process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin
  const win = createWindow({ show: !atLogin })
  // What works across vaults (reminders) starts once the login shell's PATH
  // is read (begun at launch, settled within its timeout), so a tool it
  // starts is found; the window does not wait for it. Its launch catch-up
  // comes with it, whichever vault opens.
  void loginPath.then(() => plugins.syncBackground())
  // Pull on focus. The interval exists for the case where the window never
  // loses focus at all.
  win.on('focus', () => host.active()?.onFocus())

  // Holi links, from now on and those that came before the window did. Only a
  // packaged app claims the scheme: a dev build would take every `holi:` link
  // on the machine from an installed Holi, and on macOS it is the bare
  // Electron.app that would be registered, not this app.
  if (app.isPackaged) app.setAsDefaultProtocolClient(HOLI_LINK_SCHEME)
  openLink = (url) => void openHoliLink(url)
  const launchLink = holiLinkInArgv(process.argv)
  if (launchLink !== null) heldLinks.push(launchLink)
  for (const url of heldLinks.splice(0)) openLink(url)

  const openWindow = (): BrowserWindow => {
    const existing = mainWindow
    if (existing !== null && !existing.isDestroyed()) {
      bringForward(existing)
      return existing
    }
    const fresh = createWindow()
    fresh.on('focus', () => host.active()?.onFocus())
    return fresh
  }
  showWindow = () => void openWindow()

  // The dock: the main window, opened if it was closed and brought out if a
  // launch at login left it out of sight.
  app.on('activate', () => {
    if (mainWindow === null || mainWindow.isDestroyed() || !mainWindow.isVisible()) openWindow()
  })

  // After the first window: the Developer menu sends to whatever window is
  // current, and there has to be one for the send to land.
  installAppMenu(() => mainWindow)

  /**
   * Quit has to WAIT for the flush.
   *
   * `before-quit` is synchronous: fire the teardown unawaited and the app can
   * exit before it finishes, losing the edit the commit debounce was holding.
   * So veto the first quit, flush, then quit for real. `quitting` makes the
   * second pass fall through, or this vetoes forever.
   */
  let quitting = false
  /**
   * What the plugins' quit guards ask, asked at the start, before anything
   * is torn down. Several questions are put as one.
   */
  async function confirmQuit(): Promise<boolean> {
    const questions = plugins.quitQuestions()
    if (questions.length === 0) return true
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: ['Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: questions.map((q) => q.message).join(' '),
      detail: questions.map((q) => q.detail).join('\n\n'),
    }
    try {
      const { response } =
        mainWindow === null
          ? await dialog.showMessageBox(options)
          : await dialog.showMessageBox(mainWindow, options)
      return response === 0
    } catch (error) {
      console.error('[quit] confirmation failed; quit cancelled:', formatAppLogDiagnostic(error))
      throw error
    }
  }
  const quitCoordinator = createQuitCoordinator({
    confirm: confirmQuit,
    teardown,
    recover: async (error) => {
      // Cleanup did not complete as a whole. A renderer may reopen vaults for
      // presentation, but it must not reactivate stopped lifetimes or work.
      plugins.preventActivation()
      const diagnostics = formatAppLogDiagnostic(error)
      console.error('[quit] cleanup unconfirmed; keeping Holi open:', diagnostics)
      const options: Electron.MessageBoxOptions = {
        type: 'error',
        buttons: ['Keep Holi open', 'Copy diagnostics'],
        defaultId: 0,
        cancelId: 0,
        message: 'Holi could not confirm that cleanup finished.',
        detail:
          'Some features may have stopped, and cleanup is unconfirmed. Keep this window open and preserve any editor work. Check that the affected local files and processes are available, save or copy your work, then try quitting again. Do not restart Holi until you have preserved your work. Copy diagnostics to share the cleanup failure.',
      }
      // The window may have been closed before a tray-initiated quit failed.
      // Reopen the app so the person can preserve their work; this is not a
      // claim that restoring partially stopped services is safe.
      openWindow()
      const result =
        mainWindow === null
          ? await dialog.showMessageBox(options)
          : await dialog.showMessageBox(mainWindow, options)
      if (result.response === 1) clipboard.writeText(diagnostics)
    },
  })

  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    void teardownAndQuit()
  })

  async function prepareQuit(): Promise<boolean> {
    const accepted = await quitCoordinator.request()
    if (accepted) quitting = true
    return accepted
  }

  async function teardownAndQuit(): Promise<void> {
    if (!(await prepareQuit())) return
    // Only install a candidate downloaded from the selected channel. Squirrel
    // may have staged a different channel's candidate during its check.
    await finishQuit({ installOnQuit: updater.installOnQuit, quit: () => app.quit() })
  }

  /** Everything a quit does before the process goes: by ⌘Q, the tray, or an
   *  update's restart. */
  async function teardown(): Promise<boolean> {
    let channel: ReturnType<typeof createRendererFlushChannel> | undefined
    try {
      return await mdxAdmission.quit({
        consent: mdxConsent,
        resumed: () => {
          const active = host.active()
          if (active) notifyMdxResourcesChanged(canonicalGitHubRemote(active.remote))
        },
        async reportBlocked(error) {
          console.error('[quit] unsaved MDX resource revocation; quit cancelled:', error)
          openWindow()
          const options: Electron.MessageBoxOptions = {
            type: 'error',
            buttons: ['OK'],
            message: 'Holi stayed open because an MDX resource revocation could not be saved.',
            detail:
              'The resource is blocked for this run, but the saved permission may still allow it on restart. Check that Holi can write to its local data folder, then try quitting or restarting to update again. Holi will retry saving the revocation.',
          }
          if (mainWindow === null) await dialog.showMessageBox(options)
          else await dialog.showMessageBox(mainWindow, options)
        },
        async proceed() {
          // Retrying consent removals and flushing buffers can both veto quit
          // before tearing down the compiler, plugins, vaults or updater.
          channel = createRendererFlushChannel(mainWindow, authorizeApplicationSender)
          const result = await requestFlush(channel)
          if (result !== 'flushed') {
            console.error(`[quit] buffer flush ${result}; quit cancelled so edits remain available`)
            return false
          }
          // Teardown is irreversible beyond this point; do not admit new work
          // while stopping, including work requested by a recovery renderer.
          plugins.preventActivation()
          invalidateMdxDiagnostics(false)
          await drainShutdown({
            stopBackground: async () => {
              await mdxExecutionHost.close()
              await vaultStartup
              await plugins.stopBackground()
            },
            stopPlugins: () => plugins.stopAll(),
            closeTerminals: () => terminals.closeAll(),
            disposeUpdater: () => updater.dispose(),
            settleVault: async () => {
              for (const { remote } of await registry.list()) {
                await settleVaultForQuit(host.get(remote))
              }
            },
            closeVaults: () => host.closeAll(),
            closeBridge: async () => {
              await vaultCli.dispose()
              const endpoint = cliEndpoint
              await endpoint?.dispose()
              cliEndpoint = null
              await bridge.stop()
            },
          })
          return true
        },
      })
    } catch (err) {
      console.error('[quit] teardown failed; cleanup is unconfirmed:', err)
      channel?.cancel?.()
      throw err
    }
  }
}

// Closing the last window quits, as in any app, except on macOS, where an app
// stays in the dock. While a plugin works in the background (reminders) Holi
// stays open everywhere, in the tray: a real quit is then the tray's Quit or
// ⌘Q → `before-quit`. The handler must stay registered: with none, Electron's
// default quits on Windows and Linux whatever runs.
app.on('window-all-closed', () => {
  if (inBackground.length === 0 && process.platform !== 'darwin') app.quit()
})

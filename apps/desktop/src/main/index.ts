import { SPLIT_FOCUS_EVENTS, type SplitFocusContext, type NativeSplitFocus } from '@holi/shared'
import { createSplitFocusInput } from './split-focus-input'
import { applyLiquidGlass, wantsLiquidGlass } from './liquid-glass'
import { createOpenIntentQueue, type OpenIntent } from './open-intents'
import { createOpenReceipts } from './open-receipts'
import { captureOpenPresentation } from './open-presentation'
import { realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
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
  safeStorage,
  webContents,
  webFrameMain,
  session as electronSession,
  shell,
} from 'electron'
import { HOLI_LINK_SCHEME, MDX_RESOURCE_EVENTS, holiLinkInArgv } from '@holi/shared'
import { openHoliLink as openCheckedHoliLink } from './holi-link-opener'
import { requestFlush } from './flush'
import { prepareWindowClose } from './window-close'
import { captureTab } from './tab-capture'
import { isApplicationSender, unauthorizedApplicationSender } from './application-sender'
import { vaultScheme } from './vault/asset-protocol'
import { createPageScheme } from './vault/page-protocol'
import { createHtmlPages } from './html-page-lifetime'
import type { NativeRequestWindows } from './plugin-host/native-request-windows'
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
import { createSubscriptionDisplayOwners } from './vault/subscription-display-owners'
import { createAppFrameLeases } from './plugin-host/app-frame-leases'
import { trackAppFrameDocuments } from './plugin-host/app-frame-navigation'
import { appLeaseFromHost } from '../plugins/apps/shared/bundle'
import { createNativeRequestWindows } from './plugin-host/native-request-windows'
import { pluginEvents, type PluginEventsDeps } from './plugin-host/events'
import { frameSchemes, schemeEntries, serveScheme } from './plugin-host/schemes'
import {
  changedBy,
  describeUpdate,
  shippedStatus,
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
import { drainShutdown, settleVaultsForQuit } from './shutdown'
import { createQuitCoordinator } from './quit-coordination'
import { createMdxAdmission } from './mdx-admission'
import { createMdxExecutionHost } from './mdx-execution'
import { finishQuit } from './quit-tail'
import { formatAppLogDiagnostic } from './logs/diagnostic'
import { VaultRegistry, vaultRoot } from './vault/registry'
import { scanVault } from './vault/vault-store'
import { showNotification, type NativeNotice } from './notifications'
import { createUpdater, type Updater } from './updates/updater'
import { installAppMenu } from './menu'
import { createBridgeEnv } from './bridge/env-file'
import { createBridgeServer } from './bridge/server'
import { createFrameOrigins } from './frame-origins'
import { publishCliEndpoint, type CliEndpoint } from './bridge/cli-endpoint'
import { createCliTargetResolver } from './bridge/cli-target'
import { createVaultCliInstallations } from './bridge/vault-cli'
import { enterDemoMode } from './demo-mode'

const demo = enterDemoMode(app)
demo?.stubExternal(shell)
if (demo) Object.assign(app, { holiDemoExternalUrls: demo.externalUrls })
configureSnapshotProfile(app.isPackaged, demo !== null)

install(MAIN_PLUGINS)

const { origins: FRAME_ORIGINS, acquire: acquireFrameOrigin } = createFrameOrigins()

const CORE_SEEDS = [coreSeed(MAIN_PLUGINS.map((p) => p.info))]

const applicationWindows = new Set<BrowserWindow>()
let mainWindow: BrowserWindow | null = null
let quitting = false
let quitFromLastWindow: () => Promise<boolean> = async () => false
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

const htmlPages = createHtmlPages({
  frameFromId: (process, routing) => webFrameMain.fromId(process, routing) ?? null,
})
let htmlRequestWindows: NativeRequestWindows | null = null
const pageScheme = createPageScheme((input) => {
  const owner = htmlRequestWindows?.(input.request)
  const frame = htmlRequestWindows?.frameForRequest(input.request)
  if (owner && frame !== null && frame !== undefined)
    htmlPages.served(input, owner.id, Number(frame))
})
const SCHEMES = schemeEntries([vaultScheme, pageScheme], MAIN_PLUGINS)
protocol.registerSchemesAsPrivileged(
  SCHEMES.map(({ scheme }) => ({ scheme: scheme.scheme, privileges: scheme.privileges })),
)
const FRAME_SCHEMES = frameSchemes(SCHEMES)

if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('enable-features', 'MacCatapLoopbackAudioForScreenShare')
}

interface OpenRequest {
  remote: string
  path: string
  heading?: string
  kind?: 'directory'
  focus?: false
  provenance?: 'displayed-only' | 'user'
}

let openTarget: Electron.WebContents | null = null
const heldOpenIntents = createOpenIntentQueue()

function sendOpenIntent(contents: Electron.WebContents, intent: OpenIntent): void {
  const { channel, ...request } = intent
  contents.send(channel, request)
}

const heldLinks: string[] = []
let openLink: ((url: string) => void) | null = null
let showWindow: (() => void) | null = null
const takeLink = (url: string): void => {
  if (openLink === null) heldLinks.push(url)
  else openLink(url)
}
app.on('open-url', (event, url) => {
  event.preventDefault()
  takeLink(url)
})

let pushLog: (entry: AppLogEntry) => void = () => {}
const appLog = createAppLog({ onEntry: (entry) => pushLog(entry) })
captureConsole(appLog)

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void main()
}

function bringForward(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

const TITLE_BAND_HEIGHT = 44
const TRAFFIC_LIGHT_HEIGHT = 16
const TRAFFIC_LIGHTS = { x: 14, y: (TITLE_BAND_HEIGHT - TRAFFIC_LIGHT_HEIGHT) / 2 }

let splitFocusReport: { owner: number; remote: string; context: SplitFocusContext } | null = null
let splitFocusRemote: () => string | null = () => null
let emitSplitFocus: (
  remote: string,
  event: NativeSplitFocus,
  valid: () => boolean,
) => void = () => {}

function createWindow({ show = true }: { show?: boolean } = {}): BrowserWindow {
  const liquid = wantsLiquidGlass()
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show,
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
  applicationWindows.add(win)
  let closeChannel: ReturnType<typeof createRendererFlushChannel> | undefined
  win.on(
    'close',
    prepareWindowClose({
      isQuitting: () => quitting,
      isDestroyed: () => win.isDestroyed(),
      request: () => {
        closeChannel = createRendererFlushChannel(
          win,
          (event) => isApplicationSender(event, win.webContents, mainEntryDocument),
          'window-close',
        )
        return requestFlush(closeChannel)
      },
      cancel: () => closeChannel?.cancel?.(),
      close: () => win.close(),
      lastWindow: {
        isLast: () => applicationWindows.size === 1,
        quit: () => {
          mainWindow = win
          return quitFromLastWindow()
        },
      },
      showFailure: (result) => {
        void dialog.showMessageBox(win, {
          type: 'warning',
          buttons: ['OK'],
          message: 'Holi could not finish closing this window.',
          detail:
            result === 'timeout'
              ? 'Close preparation timed out. Save your work and check Sessions, then try again.'
              : 'Save your work and check Sessions for agents still running, then try again.',
        })
      },
    }),
  )
  htmlPages.track(win.webContents, win.id)
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument && splitFocusReport?.owner === win.id)
      splitFocusReport = null
  })
  win.webContents.on('render-process-gone', () => {
    if (splitFocusReport?.owner === win.id) splitFocusReport = null
  })
  win.webContents.on('before-input-event', (event, input) => {
    const source = htmlPages.source(win.webContents.focusedFrame, win.id)
    if (!source) return
    const handle = createSplitFocusInput({
      context: () => {
        const report = splitFocusReport
        return mainWindow === win &&
          !win.isDestroyed() &&
          report?.owner === win.id &&
          report.remote === source.remote &&
          splitFocusRemote() === source.remote
          ? report.context
          : null
      },
      source: () => {
        const current = htmlPages.source(win.webContents.focusedFrame, win.id)
        return current?.nonce === source.nonce
          ? source.path.startsWith('holi:')
            ? `holi:doc:${source.path}`
            : source.path
          : null
      },
      deliver: (payload, valid) => emitSplitFocus(source.remote, payload, valid),
    })
    if (handle(input)) event.preventDefault()
  })
  mdxDocumentReady = trackMdxDocument(win.webContents, (retireDocument) => {
    if (mainWindow === win) invalidateMdxDiagnostics(retireDocument)
  })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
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
    applicationWindows.delete(win)
    if (mainWindow !== win) return
    mainWindow = [...applicationWindows].at(-1) ?? null
    mdxDocumentReady = () => false
    invalidateMdxDiagnostics()
  })
  win.webContents.on('console-message', (details) =>
    appLog.write({
      source: 'renderer',
      level: rendererLevel(details.level),
      text: details.message,
    }),
  )
  const sendFullScreen = () => win.webContents.send('window:fullscreen', win.isFullScreen())
  win.on('enter-full-screen', sendFullScreen)
  win.on('leave-full-screen', sendFullScreen)
  win.webContents.on('did-finish-load', sendFullScreen)
  const sendVisibility = () => win.webContents.send('window:visible', win.isVisible())
  win.on('show', sendVisibility)
  win.on('hide', sendVisibility)

  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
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
  win.webContents.on('did-navigate', () => {
    if (openTarget === win.webContents) openTarget = null
  })
  return win
}

async function main(): Promise<void> {
  const loginPath = loadLoginPath()
  app.on('second-instance', (_event, argv) => {
    const link = holiLinkInArgv(argv)
    if (link !== null) return takeLink(link)
    showWindow?.()
  })

  await app.whenReady()

  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    app.dock.setIcon(nativeImage.createFromPath(join(app.getAppPath(), 'build/icon.png')))
  }

  demo?.keepRendererOffGoogle(electronSession.defaultSession.webRequest)
  const session = await (demo?.session() ?? createSession())
  const commitAuthors = createCommitAuthors((remote) => session.api.commitAccounts(remote))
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

  const activity = createActivityLog({ onEntry: (entry) => send('activity:entry', entry) })
  pushLog = (entry) => send('logs:entry', entry)
  activity.write({ channel: 'app', message: `Holi ${app.getVersion()} started`, global: true })
  const terminals = createTerminals({
    send: (event) => send(`terminal:${event.kind}`, event),
    runtime: (remote) => host.get(remote),
    binDir: () => binDir,
  })

  const bridgeEnv = createBridgeEnv()
  const pluginReady = new WeakSet<object>()
  const vaultEnv = new Map<string, () => void>()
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

  const eventsDeps: PluginEventsDeps = {
    send,
    listen: (channel, handler) =>
      listenForPluginMessages(channel, handler, authorizeApplicationSender),
    liveRemote: () => plugins.displayed(),
  }
  const mdxEvents = pluginEvents(eventsDeps, MDX_RESOURCE_EVENTS)
  const splitEvents = pluginEvents(eventsDeps, SPLIT_FOCUS_EVENTS)
  splitFocusRemote = () => plugins.displayed()
  emitSplitFocus = (remote, payload, valid) => splitEvents.emit(remote, 'key', payload, valid)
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
    } catch {}
  }

  const capabilities = createCapabilityRegistry()
  const subscriptionDisplayOwners = createSubscriptionDisplayOwners()
  const appFrames = createAppFrameLeases()
  appFrameLeases = appFrames
  const plugins = createPluginHost({
    plugins: MAIN_PLUGINS,
    registry: capabilities,
    userData: userDataDir,
    credentials: demo?.credentials ?? safeStorage,
    coreSeeds: CORE_SEEDS,
    release: app.getVersion(),
    active: () => host.active(),
    rootFor: (remote) => rootFor(remote),
    events: eventsDeps,
    openAppDoor: (opener, remote) => capabilityHost.openAppDoor(opener, remote),
    appFrames,
    issueSubscriptionDisplayOwner: (input) => {
      const accountId = session.viewer?.accountId ?? null
      const generation = session.generation
      return subscriptionDisplayOwners.issue({
        ...input,
        valid: () =>
          accountId !== null &&
          session.viewer?.accountId === accountId &&
          session.generation === generation &&
          input.valid(),
      })
    },
    route: (path, route, remote) => bridge.route(path, route, remote),
    privateRoute: (path, handler, signal) => bridge.privateRoute(path, handler, signal),
    binDir: (remote) => vaultCli.forRemote(remote),
    unaskedBinDir: (remote) => vaultCli.forRemote(remote, false),
    acceptOnce: (remote, command) => bridge.acceptOnce(remote, command),
    githubToken: () => session.token(),
    frameOrigin: acquireFrameOrigin,
    call: async (remote, name, params, beforeInvoke, finalization) =>
      (
        await capabilityHost.dispatch(
          { door: 'ui', remote, name, params, beforeInvoke },
          finalization,
        )
      ).value,
    activity: activity.write,
    focused: () => BrowserWindow.getFocusedWindow() !== null,
    window: () => (mainWindow === null || mainWindow.isDestroyed() ? null : mainWindow),
    notify: notifyUnfocused,
    navigate: (plugin, remote, name, payload) => {
      const request = { remote, plugin, name, payload, provenance: 'user' as const }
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
      open: (remote, path) => showPath(remote, path, { provenance: 'user' }),
      viewerLogin: () => session.viewer?.login ?? null,
      notify: (notice) => showNotification(notice),
    },
  })

  const subscriptions = createSubscriptions(join(app.getPath('userData'), 'subscriptions.json'))
  const host = createVaultHost({
    registry,
    beforeOpen: () => loginPath,
    prepareClone: async (remote) => {
      const entry = (await registry.list()).find((candidate) => candidate.remote === remote)
      if (!entry) throw new Error(`no such vault: ${remote}`)
      await prepareManagedClone(entry.path)
      await plugins.seed(entry.path)
    },
    resolveDefaultBranch: async (remote) => {
      if (session.token() === null)
        throw new Error('GitHub sign-in is required to verify the default branch')
      const branch = (await session.api.repo(remote)).defaultBranch
      if (branch === null) throw new Error(`GitHub did not report a default branch for ${remote}`)
      return branch
    },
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
      if (!pluginReady.has(runtime)) return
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
    onSyncFailing: (remote, text) =>
      gate.run(
        remote,
        () =>
          void notifyUnfocused({ title: `${remote}: sync is failing`, body: scrubSecrets(text) }),
      ),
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
    onHeldBack: (remote, files) =>
      gate.run(remote, () => send('vault:heldback', { remote, files })),
    onCommitted: (remote, paths) =>
      gate.run(remote, () => send('vault:committed', { remote, paths })),
    activity: activity.write,
    onPulled: ({ remote, root }, { from, to }) => {
      const runtime = gate.capture(remote)
      if (!runtime) return
      const viewer = session.viewer
      const generation = session.generation
      const login = viewer?.login
      if (!login) return
      const found = <T>(what: string, search: Promise<T[]>): Promise<T[]> =>
        search.catch((err: unknown) => {
          console.error(`[${what}] mentions after pull:`, err)
          return []
        })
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
    onLeave: async (remote) => {
      await plugins.stop(remote)
      await terminals.closeRemote(remote)
      if (plugins.displayed() === remote) plugins.setDisplayed(null)
    },
  })

  const gate = createRuntimeGate({
    get: (remote) => host.get(remote),
  })

  const windowForAppRequest = createNativeRequestWindows({
    webRequest: electronSession.defaultSession.webRequest,
    contentsForId: (id) => webContents.fromId(id),
    windowForContents: (contents) => BrowserWindow.fromWebContents(contents),
  })

  htmlRequestWindows = windowForAppRequest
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

  const uiReports = createUiReports()

  electronSession.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission !== 'geolocation')
  })
  electronSession.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const refuse = (): void => (callback as unknown as (streams: null) => void)(null)
    if (request.frame === null || request.frame.parent !== null) return refuse()
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then(([screen]) => {
        if (screen === undefined) return refuse()
        callback({ video: screen, ...(request.audioRequested ? { audio: 'loopback' } : {}) })
      })
      .catch(refuse)
  })
  const members = createMembersCache((remote) => session.api.collaborators(remote))
  const rootFor = async (remote: string): Promise<string | null> => {
    return (
      host.get(remote)?.root ??
      (await registry.list()).find((e) => e.remote === remote)?.path ??
      null
    )
  }

  const openReceipts = createOpenReceipts()
  plugins.onDisplayChange(() => {
    splitFocusReport = null
    openReceipts.invalidate()
  })
  ipcMain.on('vault:opened', (event, answer: unknown) => {
    if (authorizeApplicationSender(event)) openReceipts.acknowledge(event.sender, answer)
  })
  ipcMain.handle('vault:open-admit', (event, id: unknown) => {
    return authorizeApplicationSender(event) && typeof id === 'string'
      ? openReceipts.admit(id, event.sender)
      : false
  })

  const showPath = (
    remote: string,
    path: string,
    {
      heading,
      focus = true,
      kind,
      provenance = 'displayed-only',
    }: {
      heading?: string
      focus?: boolean
      kind?: 'directory'
      provenance?: 'displayed-only' | 'user'
    } = {},
  ): { window: BrowserWindow; opened: Promise<void> } => {
    const lease = plugins.presentationLease(remote)
    const sourceWindow = mainWindow
    const valid =
      provenance === 'user'
        ? () => true
        : sourceWindow !== null && !sourceWindow.isDestroyed()
          ? captureOpenPresentation(sourceWindow, () => mainWindow === sourceWindow && lease())
          : () => false
    if (!valid() && provenance !== 'user')
      throw new CapabilityError('FORBIDDEN', 'The requested vault is not displayed.')
    const request: OpenRequest = { remote, path, provenance }
    if (kind !== undefined) request.kind = kind
    if (heading !== undefined) request.heading = heading
    if (!focus) request.focus = false
    let win = provenance === 'user' ? mainWindow : sourceWindow
    if (provenance === 'user' && (win === null || win.isDestroyed())) {
      win = createWindow({ show: focus })
      win.on('focus', () => host.active()?.onFocus())
      if (!focus) win.showInactive()
    } else if (win === null || win.isDestroyed()) {
      throw new CapabilityError('FORBIDDEN', 'The requested vault is no longer displayed.')
    } else if (focus) {
      bringForward(win)
    } else {
      if (win.isMinimized()) win.restore()
      win.showInactive()
    }
    const requestId = randomUUID()
    const contents = win.webContents
    let pending = true
    const current = provenance === 'user' ? () => true : () => pending && valid()
    const opened =
      provenance === 'user' ? Promise.resolve() : openReceipts.request(requestId, contents, current)
    void opened
      .finally(() => {
        pending = false
      })
      .catch(() => {})
    if (provenance !== 'user') {
      const closed = () => openReceipts.close(contents)
      contents.once('destroyed', closed)
      void opened.finally(() => contents.removeListener('destroyed', closed)).catch(() => {})
    }
    heldOpenIntents.send(
      { channel: 'vault:open', ...request, requestId },
      openTarget !== null && !openTarget.isDestroyed(),
      (intent) => {
        if (openTarget !== null) sendOpenIntent(openTarget, intent)
      },
      current,
      () => openReceipts.invalidate(),
    )
    return { window: win, opened }
  }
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
  const openReadyIn = (win: BrowserWindow): Promise<void> =>
    openTarget === win.webContents
      ? Promise.resolve()
      : new Promise((resolve) => {
          readyWaiters.push({ contents: win.webContents, resolve })
          win.webContents.once('destroyed', () => {
            const i = readyWaiters.findIndex((w) => w.resolve === resolve)
            if (i >= 0) readyWaiters.splice(i, 1)
            resolve()
          })
        })

  const checkAndOpenHoliLink = (url: string) =>
    openCheckedHoliLink(url, {
      vaults: () => registry.list(),
      showPath: (remote, path, options) =>
        showPath(remote, path, { ...options, provenance: 'user' }),
    })
  const openHoliLink = async (url: string): Promise<void> => {
    const result = await checkAndOpenHoliLink(url)
    if (result.ok) return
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

  const showInActive = (remote: string, path: string, focus: boolean) => {
    if (host.get(remote) === null) throw vaultNotOpen()
    if (plugins.displayed() !== remote)
      throw new CapabilityError('FORBIDDEN', 'The requested vault is not displayed.')
    return showPath(remote, path, { focus })
  }
  let screenshots: Promise<unknown> = Promise.resolve()

  let skillsQueue: Promise<unknown> = Promise.resolve()
  const skillsExclusive = <T>(job: () => Promise<T>): Promise<T> => {
    const run = skillsQueue.then(job, job)
    skillsQueue = run.catch(() => {})
    return run
  }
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

  const vaultCaps = vaultCapabilities({
    open: async (remote, path) => {
      await showInActive(remote, path, true).opened
    },
    screenshot: (remote, path) => {
      const lease = plugins.presentationLease(remote)
      const sourceWindow = mainWindow
      const current =
        sourceWindow !== null && !sourceWindow.isDestroyed()
          ? captureOpenPresentation(
              sourceWindow,
              () => mainWindow === sourceWindow && lease() && host.get(remote) !== null,
            )
          : () => false
      const run = async () => {
        if (!current())
          throw new CapabilityError('FORBIDDEN', 'The requested vault is no longer displayed.')
        const delivery = showInActive(remote, path, false)
        await delivery.opened
        return captureTab(
          delivery.window,
          remote,
          path,
          openReadyIn(delivery.window),
          authorizeApplicationSender,
          current,
        )
      }
      const shot = screenshots.then(run, run)
      screenshots = shot.catch(() => {})
      return shot
    },
    skillsStatus: async (remote) => {
      const root = await rootFor(remote)
      if (root === null) throw new CapabilityError('UNAVAILABLE', 'No vault is open.')
      const [{ pending, linked }, state, settings] = await Promise.all([
        shippedStatus(root, await plugins.contributions(root)),
        readSeedState(root),
        readVaultSettings(root),
      ])
      return {
        pending,
        linked,
        release: state.release ?? null,
        autoUpdate: settings.autoUpdateSkills,
      }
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
  capabilities.register(
    COMMENT_NAMESPACES,
    commentCapabilities({ login: () => session.viewer?.login ?? null }),
  )
  const capabilityHost = createCapabilityHost({
    registry: capabilities,
    rootFor,
    get: (remote) => host.get(remote),
    core: createCoreServices({
      get: (remote) => host.get(remote),
      members,
      reports: uiReports,
    }),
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

  const preCommit = createVaultPreCommit({ file: join(userDataDir, 'pre-commit-allowed.json') })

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
    subscriptionDisplayOwners,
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
    onCommitAuthors: (remote) => gate.run(remote, () => send('vault:authors', { remote })),
    reportUi: (remote, report) => {
      if (remote === plugins.displayed() && mainWindow && !mainWindow.isDestroyed())
        splitFocusReport = report.splitFocus
          ? { owner: mainWindow.id, remote, context: report.splitFocus }
          : null
      uiReports.set(remote, report)
      plugins.report(remote, report)
    },
    registry,
    session,
    mdxTrust,
    mdxConsent,
    mdxCompiler,
    mdxExecutionHost,
    htmlPages,
    htmlPageOwner: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : null),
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
            async () => {},
            (runtime) => plugins.reconcile(runtime, 'open'),
          )
          updateSkillsOnOpen(remote)
        },
        (remote, error) => console.error(`[vault] startup failed for ${remote}:`, error),
      )
    })
    .catch((error) => console.error('[vault] startup registry failed:', error))

  quitFromLastWindow = teardownAndQuit
  const win = createWindow()
  void loginPath.then(() => plugins.syncBackground())
  win.on('focus', () => host.active()?.onFocus())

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

  app.on('activate', () => {
    if (mainWindow === null || mainWindow.isDestroyed() || !mainWindow.isVisible()) openWindow()
  })

  installAppMenu(() => mainWindow)

  async function confirmQuit(): Promise<boolean> {
    const questions = await plugins.quitQuestions()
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

  async function teardownAndQuit(): Promise<boolean> {
    if (!(await prepareQuit())) return false
    await finishQuit({ installOnQuit: updater.installOnQuit, quit: () => app.quit() })
    return true
  }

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
          channel = createRendererFlushChannel(mainWindow, authorizeApplicationSender)
          const result = await requestFlush(channel)
          if (result !== 'flushed') {
            console.error(`[quit] buffer flush ${result}; quit cancelled so edits remain available`)
            return false
          }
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
            settleVault: () =>
              settleVaultsForQuit({
                list: () => registry.list(),
                get: (remote) => host.get(remote),
              }),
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

app.on('window-all-closed', () => app.quit())

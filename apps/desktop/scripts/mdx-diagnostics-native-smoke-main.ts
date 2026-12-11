import assert from 'node:assert/strict'
import { createMdxNavigationProbes } from './mdx-navigation-native-probes'
import { scanVault } from '../src/main/vault/vault-store'
import { exerciseRouterNativeRaces } from './mdx-router-native-races'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, session, type WebContents } from 'electron'
import { emptyVaultSnapshot, MDX_RESOURCE_EVENTS } from '@holi/shared'
import {
  isApplicationSender,
  unauthorizedApplicationSender,
  type SenderEvent,
} from '../src/main/application-sender'
import { GitHubSession } from '../src/main/github/session'
import { TokenStore } from '../src/main/github/token-store'
import { registerIpc } from '../src/main/ipc'
import { createMdxConsentStore } from '../src/main/mdx-consent'
import { trackMdxDocument } from '../src/main/mdx-document-lifetime'
import { createRouter } from '../src/main/router'
import { toEnvelope, type TrpcEnvelope } from '../src/main/trpc-call'
import type { ActiveVault, VaultHost } from '../src/main/vault/active-vault'
import { VaultRegistry } from '../src/main/vault/registry'
import { createGuestProbes } from './mdx-compiler-guest-probes'
import { fixtureOrigins, observeMdxNativeNetwork } from './mdx-native-network-observation'
import { createMdxResources } from '../src/main/mdx-resources'
import { createNativeMdxScenarios } from './mdx-diagnostics-native-scenarios'
import { createMdxTrustStore } from '../src/main/mdx-trust'
import { createMdxExecutionHost } from '../src/main/mdx-execution'
import { createMdxExecutionProbes } from './mdx-execution-native-probes'
import { classifyMdxFailure, observeMdxFailure } from './mdx-private-observation'

const {
  HOLI_MDX_SMOKE_PROFILE,
  HOLI_MDX_SMOKE_VAULT,
  HOLI_MDX_SMOKE_FIXTURE_SHA: fixtureSha,
  HOLI_MDX_SMOKE_MODE: mode,
} = process.env
assert(HOLI_MDX_SMOKE_PROFILE && HOLI_MDX_SMOKE_VAULT, 'Dedicated fixture paths are required')
const cssResources = mode === 'css-resources'
const documentMedia = mode === 'document-media'
const externalExecution = mode === 'external-execution' || cssResources || documentMedia
const executionEnabled =
  externalExecution || mode === 'execution' || mode === 'editor' || mode === 'navigation'
const external = mode === 'external' || externalExecution
assert(
  !external || (fixtureSha && /^[a-f0-9]{40}$/.test(fixtureSha)),
  'A pinned public fixture SHA is required',
)
const profile = HOLI_MDX_SMOKE_PROFILE
const vault = HOLI_MDX_SMOKE_VAULT
app.setName(basename(dirname(profile)))
app.setPath('userData', join(profile, 'userData'))
app.setPath('sessionData', join(profile, 'sessionData'))

const remote = 'fixture/isolated-mdx'
const fixtureAccountId = 507
const path = 'notes/fixture.mdx'
const file = join(vault, path)
const entry = join(app.getAppPath(), 'renderer/index.html')
const entryDocument = pathToFileURL(entry).href
const otherDocument = join(app.getAppPath(), 'renderer/other.html')
const otherDocumentUrl = pathToFileURL(otherDocument).href
// This never exists. Only the current fixture window can request this one local file.
const missingDocument = pathToFileURL(join(profile, 'missing-navigation.html')).href
const preload = join(app.getAppPath(), 'preload.cjs')
let win: BrowserWindow | null = null
let recoveredWindows = 0
let guestCreations = 0
let artifactGuestProbes = 0
let inspectedSources = 0
let mdxDocumentReady = () => false
let retireDocument = (_retireDocument: boolean) => {}
let preventedNavigations = 0
let errorPageRace: Promise<TrpcEnvelope> | null = null
let missingNavigation: ReturnType<typeof navigationGate> | null = null
let closeRouter = () => {}
let resourcePushes = 0
let ambientCookieHosts = 0
const blockedRequests: string[] = []
const guestProbes: Array<{ url: string; result: Record<string, unknown> }> = []
let adversaries: Awaited<ReturnType<typeof createGuestProbes>> | null = null
const executionHost = executionEnabled ? createMdxExecutionHost(() => win) : undefined
const compiler = createMdxResources(join(app.getAppPath(), 'out/mdx-compiler'))
const trustStore = createMdxTrustStore(join(profile, 'mdx-trust.json'))
const navigation =
  mode === 'navigation' && executionHost
    ? createMdxNavigationProbes(executionHost, trustStore, () => win)
    : null
const consent = createMdxConsentStore(join(profile, 'mdx-consent.json'))
// The store supports only the MDX dependency diagnostics purpose. Match the rest
// of its scope here; the runner supplies the canonical isolated fixture root.
const isFixtureScope = (scope: Parameters<typeof consent.grant>[0]) =>
  scope.root === vault && scope.remote === remote && scope.accountId === String(fixtureAccountId)
const observedConsent: typeof consent = {
  ...consent,
  async grant(scope, stillOwned) {
    // Pause a router-admitted approval at the consent seam. Forward its original
    // ownership check to the real store; don't fabricate a write or a rejection.
    const race = missingNavigation
    if (race) {
      race.approvalAdmitted.resolve()
      await race.releaseApproval.promise
    }
    return consent.grant(scope, stillOwned)
  },
  revoke(scope) {
    // The store blocks new access synchronously at admission, not at disk removal.
    const removal = consent.revoke(scope)
    if (isFixtureScope(scope)) observedNetwork.admittedRevocation(scope.origin)
    return removal
  },
}
let inspectionHold: {
  admitted: ReturnType<typeof gate>
  release: ReturnType<typeof gate>
  claimed: boolean
} | null = null

const ownerOrdinals = new WeakMap<object, number>()
let nextOwnerOrdinal = 0
let pendingInspections = 0
const diagnosticEvent = (event: Record<string, string | number | boolean | null>) => {
  try {
    console.error(`[holi-mdx-diagnostic] ${JSON.stringify(event)}`)
  } catch {}
}
const observedCompiler: typeof compiler = {
  ...compiler,
  createOwner(isCurrent) {
    const ordinal = ++nextOwnerOrdinal
    const owner = compiler.createOwner(async () => {
      const current = await isCurrent()
      if (!current) {
        diagnosticEvent({ event: 'owner-currentness', ordinal, current: false })
      }
      return current
    })
    ownerOrdinals.set(owner, ordinal)
    diagnosticEvent({ event: 'owner-created', ordinal })
    return owner
  },
  retireOwner(owner) {
    const ordinal = ownerOrdinals.get(owner) ?? 0
    diagnosticEvent({ event: 'owner-retired', ordinal, retired: true })
    compiler.retireOwner(owner)
  },
  invalidate() {
    diagnosticEvent({ event: 'compiler-invalidated', ordinal: 0, current: false })
    compiler.invalidate()
  },
  async inspect(...args) {
    inspectedSources += 1
    const ordinal = ownerOrdinals.get(args[0]) ?? 0
    const started = performance.now()
    pendingInspections += 1
    diagnosticEvent({
      event: 'inspection-start',
      ordinal,
      mode: args[4]?.emitArtifact ? 'artifact' : 'diagnostics',
      pending: pendingInspections,
      elapsedMs: 0,
    })
    try {
      const result = await compiler.inspect(...args)
      const held = inspectionHold
      if (held && !held.claimed && args[3] === 'js') {
        held.claimed = true
        held.admitted.resolve()
        await held.release.promise
      }
      return result
    } catch (error) {
      observeMdxFailure(diagnosticEvent, () => ({
        event: 'inspection-error',
        ordinal,
        mode: args[4]?.emitArtifact ? 'artifact' : 'diagnostics',
        pending: pendingInspections,
        elapsedMs: Math.round(performance.now() - started),
        classification: classifyMdxFailure(error, args[2]),
        aborted: args[2]?.aborted ?? false,
      }))
      throw error
    } finally {
      pendingInspections -= 1
      diagnosticEvent({
        event: 'inspection-end',
        ordinal,
        mode: args[4]?.emitArtifact ? 'artifact' : 'diagnostics',
        pending: pendingInspections,
        elapsedMs: Math.round(performance.now() - started),
      })
    }
  },
}

// Keep the original injected local graph/guest scenarios separate from the
// application router. The FileView and external driver never call this instance.
const legacyScenarios = createNativeMdxScenarios({
  vault,
  remote,
  compiler,
  trustStore,
  inspect: observedCompiler.inspect,
})

const authorizeSender = (event: SenderEvent) =>
  mdxDocumentReady() &&
  isApplicationSender(event, win && !win.isDestroyed() ? win.webContents : null, entryDocument)

const invoke = (channel: string, handler: (input: unknown) => unknown) =>
  ipcMain.handle(channel, (event, input) => {
    if (!authorizeSender(event)) throw unauthorizedApplicationSender()
    return Promise.resolve()
      .then(() => handler(input))
      .catch((error: unknown) => {
        if (executionEnabled) console.error(channel, error)
        throw error
      })
  })

if (navigation) invoke('smoke:navigation', (input) => navigation.probe(input))

const observedNetwork = observeMdxNativeNetwork(fixtureSha ?? '')
const stopObservingApprovals = consent.onSavedApproval((scope) => {
  if (isFixtureScope(scope)) observedNetwork.savedApproval(scope.origin)
})
invoke('smoke:arm-stream', (kind) => observedNetwork.armStream(kind))
invoke('smoke:stream-status', (kind) => observedNetwork.streamStatus(kind))

invoke('smoke:status', async () => ({
  runtime: process.versions,
  userData: app.getPath('userData'),
  sessionData: app.getPath('sessionData'),
  appPath: app.getAppPath(),
  vault,
  recoveredWindows,
  guestCreations,
  artifactGuestProbes,
  artifactSourceExecuted: '__holi_artifact_source_executed__' in globalThis,
  inspectedSources,
  network: observedNetwork.network,
  resourcePushes,
  preventedNavigations,
  ambientCookieHosts,
  blockedRequests,
  guestProbes,
  ...legacyScenarios.status(),
  executionAsset: executionEnabled ? await identifyRuntime() : null,
  ...(externalExecution
    ? {
        consentVersion: JSON.parse(await readFile(join(profile, 'mdx-consent.json'), 'utf8'))
          .version,
      }
    : {}),
  compilerAssets: await Promise.all(
    ['guest.html', 'guest.js'].map(async (name) => ({
      name,
      bytes: (await readFile(join(app.getAppPath(), 'out/mdx-compiler', name))).byteLength,
    })),
  ),
}))
// Use the same preload and a real local document in a different WebContents.
// The production IPC guard must reject it even when handed valid current IDs.
invoke('smoke:other-document', async (operation: unknown) => {
  const other = new BrowserWindow({ show: false, webPreferences })
  try {
    await other.loadFile(executionEnabled ? entry : otherDocument)
    return await other.webContents.executeJavaScript(
      `window.holi.trpc(${JSON.stringify(operation)})`,
    )
  } finally {
    other.destroy()
  }
})

invoke('smoke:public-guest-policy', async () => {
  assert(adversaries)
  return adversaries.policy(compiler)
})
invoke('smoke:guest-healthy', () => {
  assert(adversaries)
  adversaries.assertHealthy()
  return true
})

invoke('smoke:hold-compiler', async () => {
  assert(adversaries)
  await adversaries.hold()
  return true
})

invoke('smoke:scenarios', () => {
  assert(adversaries)
  return legacyScenarios.run(adversaries)
})

app.on('web-contents-created', (_event, contents: WebContents) => {
  if (contents.session !== session.defaultSession) {
    const compilerDocument = 'https://mdx-compiler.invalid/guest.html'
    contents.once('did-start-navigation', ({ url, isMainFrame }) => {
      if (!isMainFrame || url !== compilerDocument) return
      guestCreations += 1
      contents.on('console-message', ({ message }) => {
        if (
          contents.getURL() === compilerDocument &&
          message === 'HOLI_NATIVE_ARTIFACT_RESULT_INERT'
        )
          artifactGuestProbes += 1
      })
      contents.once('did-finish-load', () => {
        if (contents.getURL() !== compilerDocument) return
        void contents
          .executeJavaScript(
            `(() => {
        const take = window.__holiMdxTakeResult;
        window.__holiMdxTakeResult = () => {
          const result = take();
          if (globalThis.__holi_artifact_source_executed__ === true)
            throw Error('Vault source executed in compiler guest');
          if (result) console.info('HOLI_NATIVE_ARTIFACT_RESULT_INERT');
          return result;
        };
        return ({
        globals: { process: typeof process, require: typeof require, holi: typeof holi, electron: typeof electron, bridge: typeof holiSmoke },
        storage: { hasCookies: document.cookie !== '', local: localStorage.length, session: sessionStorage.length },
        hasCredentialMarker: localStorage.getItem('holi-native-default-credential-507') !== null,
      })})()`,
          )
          .then((result) => {
            guestProbes.push({
              url: contents.isDestroyed() ? 'destroyed' : contents.getURL(),
              result,
            })
          })
          .catch(() => undefined)
      })
    })
    return
  }
  contents.on('will-navigate', (event) => {
    if (win?.webContents === contents && event.url === entryDocument) return
    event.preventDefault()
    if (win?.webContents === contents && event.url === otherDocumentUrl) preventedNavigations += 1
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

const webPreferences = {
  preload,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  nodeIntegrationInSubFrames: executionEnabled && !externalExecution,
}

async function identifyRuntime() {
  const path = 'out/mdx-runtime/runtime.js'
  const bytes = await readFile(join(app.getAppPath(), path))
  return { path, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }
}

async function createEditorWindow() {
  const created = new BrowserWindow({ width: 1120, height: 820, show: true, webPreferences })
  win = created
  mdxDocumentReady = trackMdxDocument(created.webContents, (retire) => {
    if (win === created) retireDocument(retire)
  })
  created.webContents.on('render-process-gone', (_event, details) => {
    if (win !== created) return
    win = null
    recoveredWindows += 1
    console.log(`SMOKE_RENDERER_CRASH_RECOVERY:${details.reason}:${recoveredWindows}`)
    setTimeout(() => void createEditorWindow(), 100)
  })
  await created.loadFile(entry)
}

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function navigationGate(webContentsId: number) {
  return {
    webContentsId,
    requested: gate(),
    releaseRequest: gate(),
    approvalAdmitted: gate(),
    releaseApproval: gate(),
  }
}

async function exerciseErrorPage(
  current: BrowserWindow,
  routes: ReturnType<ReturnType<typeof createRouter>['createCaller']>['mdxTrust'],
  priorContext: string,
) {
  assert(adversaries)
  const contents = current.webContents
  const race = (missingNavigation = navigationGate(contents.id))
  const started = gate()
  const onStart = ({ isMainFrame, url }: { isMainFrame: boolean; url: string }) => {
    if (isMainFrame && url === missingDocument) started.resolve()
  }
  let failure: { code: number; description: string } | undefined
  const onFailure = (
    _event: unknown,
    code: number,
    description: string,
    url: string,
    main: boolean,
  ) => {
    if (main && url === missingDocument) failure = { code, description }
  }
  let didNavigate = false
  const onNavigate = () => {
    didNavigate = true
  }
  contents.on('did-start-navigation', onStart)
  contents.on('did-fail-provisional-load', onFailure)
  contents.on('did-navigate', onNavigate)
  const loading = toEnvelope(current.loadURL(missingDocument))
  const senderCurrent = () => authorizeSender({ sender: contents, senderFrame: contents.mainFrame })
  try {
    await Promise.race([
      Promise.all([started.promise, race.requested.promise]),
      loading.then(() => {
        throw new Error('Missing-file navigation did not pause in the provisional document')
      }),
    ])
    assert(senderCurrent(), 'The provisional load lost the current application sender')
    const input = { remote, path: 'notes/probe.mdx', context: priorContext }
    // Use the real routes on the main side for these two outstanding results:
    // Electron discards replies to the old renderer when its document commits away.
    // The context came from the still-current renderer via the guarded IPC route.
    const { lease } = await routes.acquireDiagnosticsLease(input)
    const source = await readFile(file, 'utf8')
    assert((await routes.compile({ lease, generation: 1, source })).length > 0)
    const state = await routes.externalResources({ lease })
    assert.deepEqual(
      state.pending.map(({ origin }) => origin),
      [fixtureOrigins[0]],
    )
    const approval = toEnvelope(
      routes.approveExternalResource({ lease, requestId: state.pending[0]!.id }),
    )
    await Promise.race([
      race.approvalAdmitted.promise,
      approval.then((result) => {
        throw new Error(`Approval did not reach the consent seam: ${JSON.stringify(result)}`)
      }),
    ])

    const work = await routes.acquireDiagnosticsLease(input)
    const held = adversaries.hold()
    const compile = toEnvelope(
      routes.compile({ ...work, generation: 1, source: '# Held across the error page\n' }),
    )
    await held
    race.releaseRequest.resolve()
    assert.equal((await loading).ok, false, 'The owned nonexistent file unexpectedly loaded')
    assert.deepEqual(failure, { code: -6, description: 'ERR_FILE_NOT_FOUND' })
    assert.equal(didNavigate, false, 'Electron emitted a successful navigation for the error page')
    assert(!senderCurrent(), 'The committed error page was accepted as the application sender')
    await assert.rejects(routes.status({ remote }), /context changed/i)
    await assert.rejects(routes.acquireDiagnosticsLease(input), /MDX context unavailable/i)
    race.releaseApproval.resolve()
    const [approvalResult, compileResult] = await Promise.all([approval, compile])
    assert(
      !approvalResult.ok && /MDX resource request unavailable/i.test(approvalResult.message),
      'The admitted approval survived the committed error page',
    )
    assert(
      !compileResult.ok && /cancel|supersed|unavailable|invalidated/i.test(compileResult.message),
      'The held compile was not cancelled by the committed error page',
    )
    return {
      error: 'ERR_FILE_NOT_FOUND',
      didNavigate,
      approvalRejected: true,
      compileRejected: true,
    }
  } finally {
    race.releaseRequest.resolve()
    race.releaseApproval.resolve()
    missingNavigation = null
    contents.off('did-start-navigation', onStart)
    contents.off('did-fail-provisional-load', onFailure)
    contents.off('did-navigate', onNavigate)
    await loading
    await current.loadFile(entry)
  }
}

let cssQuitInspection: {
  drained: ReturnType<typeof gate>
  inspected: ReturnType<typeof gate>
} | null = null
let fixtureCleanup: Promise<void> | null = null
const cleanupFixture = () => {
  if (fixtureCleanup) return fixtureCleanup
  fixtureCleanup = (async () => {
    if (!executionEnabled) mdxDocumentReady = () => false
    inspectionHold?.release.resolve()
    navigation?.release()
    closeRouter()
    legacyScenarios.close()
    stopObservingApprovals()
    observedNetwork.close()
    const results = await Promise.allSettled([
      executionHost?.close(),
      compiler.close(),
      adversaries?.close(),
    ])
    const failure = results.find((result) => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  })()
  return fixtureCleanup
}

if (executionEnabled) app.on('window-all-closed', () => {})

app
  .whenReady()
  .then(async () => {
    if (externalExecution) {
      await writeFile(
        join(profile, 'mdx-consent.json'),
        JSON.stringify({
          version: 1,
          grants: fixtureOrigins.map((origin) => ({
            origin,
            root: vault,
            remote,
            accountId: String(fixtureAccountId),
          })),
        }),
      )
    }
    const defaultSession = session.defaultSession
    defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    defaultSession.setPermissionCheckHandler(() => false)
    defaultSession.on('will-download', (event) => event.preventDefault())
    const extraAssets = join(app.getAppPath(), 'renderer/assets')
    const rendererAssets = new Set([
      ...(await readdir(extraAssets).catch(() => [])).map((name) => join(extraAssets, name)),
      entry,
      otherDocument,
      join(app.getAppPath(), 'renderer/renderer.js'),
      join(app.getAppPath(), 'renderer/renderer.css'),
    ])
    defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const race = missingNavigation
      if (
        race &&
        details.url === missingDocument &&
        details.webContentsId === race.webContentsId &&
        details.method === 'GET' &&
        details.resourceType === 'mainFrame'
      ) {
        race.requested.resolve()
        // Let Chromium read the real missing file only after the original
        // document has acquired fresh work during the provisional navigation.
        void race.releaseRequest.promise.then(() => callback({}))
        return
      }
      let localPath = ''
      try {
        if (details.url.startsWith('file://'))
          localPath = decodeURIComponent(new URL(details.url).pathname)
      } catch {
        // Malformed URL, still denied below.
      }
      if (details.method === 'GET' && rendererAssets.has(localPath)) callback({})
      else {
        blockedRequests.push(details.resourceType)
        callback({ cancel: true })
      }
    })
    if (executionEnabled) {
      await defaultSession.cookies.set({
        url: 'https://mdx-execution.invalid',
        name: 'holi-native-default-credential-507',
        value: 'synthetic-only',
        secure: true,
        httpOnly: true,
      })
      assert.equal(
        (await defaultSession.cookies.get({ name: 'holi-native-default-credential-507' })).length,
        1,
      )
      const outside = join(dirname(vault), 'outside-execution-allowlist.txt')
      await writeFile(outside, 'synthetic arbitrary filesystem canary')
      invoke(
        'smoke:execution',
        createMdxExecutionProbes({
          getWindow: () => win,
          shutdown: cleanupFixture,
          pauseQuit: () => {
            assert(cssResources && !cssQuitInspection)
            const drained = gate()
            const inspected = gate()
            cssQuitInspection = { drained, inspected }
            return { drained: drained.promise, resume: inspected.resolve }
          },
          replaceOwner: async () => {
            assert(win && !win.isDestroyed())
            win.destroy()
            await createEditorWindow()
          },
          file: pathToFileURL(outside).href,
          observeCss: cssResources,
        }),
      )
      invoke('smoke:subframe', async (operation) => {
        assert(win && !win.isDestroyed())
        const contents = win.webContents
        const frameUrl = entryDocument + '?native-ipc-frame'
        await contents.executeJavaScript(`new Promise((resolve, reject) => {
          const frame = document.createElement('iframe');
          frame.hidden = true; frame.id = 'fixture-ipc-frame';
          frame.onload = () => resolve(true); frame.onerror = reject;
          frame.src = ${JSON.stringify(frameUrl)}; document.body.append(frame);
        })`)
        try {
          const frame = contents.mainFrame.frames.find((frame) => frame.url === frameUrl)
          assert(frame && !frame.detached)
          return await frame.executeJavaScript(`window.holi.trpc(${JSON.stringify(operation)})`)
        } finally {
          await contents.executeJavaScript(`document.querySelector('#fixture-ipc-frame')?.remove()`)
        }
      })
    }
    for (const origin of external ? fixtureOrigins : []) {
      const url = `${origin}/`
      const name = 'mdx-fixture-cookie'
      await defaultSession.cookies.set({
        url,
        name,
        value: 'synthetic-only',
        secure: true,
        httpOnly: true,
      })
      if ((await defaultSession.cookies.get({ url, name })).length === 1) ambientCookieHosts += 1
    }
    if (!executionEnabled) adversaries = await createGuestProbes()
    await mkdir(join(vault, 'notes'), { recursive: true })
    if (!executionEnabled) await writeFile(file, '# Café 🪿\n\nCafé 🪿 {1 + }\n')
    await writeFile(join(vault, 'notes/probe.mdx'), '# Isolated diagnostics ownership probe\n')
    const registry = new VaultRegistry(join(profile, 'vaults.json'))
    await registry.add({ remote, path: vault, name: 'isolated-mdx', lastOpenedAt: '2026-01-01' })
    // Synthetic, ephemeral credential only. Never open an OS keychain or allow
    // the unrelated GitHub API to contact the network from the fixture.
    const token = new TokenStore(join(profile, 'synthetic-auth.enc'), {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(plain),
      decryptString: (bytes) => bytes.toString('utf8'),
    })
    await token.write({
      accountId: fixtureAccountId,
      login: 'fixture-user',
      token: 'synthetic-only',
      scopes: [],
    })
    let syntheticAccount = fixtureAccountId
    const github = await GitHubSession.load({
      store: token,
      sleep: async () => {},
      fetch: async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url === 'https://github.com/login/device/code' && init?.method === 'POST')
          return Response.json({
            device_code: 'synthetic-only',
            user_code: 'SYNTHETIC',
            verification_uri: 'https://example.invalid/',
            expires_in: 600,
            interval: 1,
          })
        if (url === 'https://github.com/login/oauth/access_token' && init?.method === 'POST')
          return Response.json({
            access_token: 'synthetic-' + syntheticAccount,
            token_type: 'bearer',
            scope: 'repo',
          })
        if (url === 'https://api.github.com/user')
          return Response.json({ id: syntheticAccount, login: 'fixture-' + syntheticAccount })
        throw new Error('Fixture GitHub API is offline for this request')
      },
    })
    const selectAccount = async (id: unknown) => {
      assert(id === 507 || id === 508)
      syntheticAccount = id
      const flow = await github.signIn()
      const result = await flow.wait()
      assert.equal(result.kind, 'granted')
      assert.equal(github.viewer?.accountId, id)
      return true
    }
    if (externalExecution) invoke('smoke:select-account', selectAccount)
    let navigationSnapshot =
      mode === 'navigation' ? await scanVault(vault, []) : emptyVaultSnapshot()
    const activeVault = {
      remote,
      root: vault,
      repo: { root: vault, log: async () => [] },
      snapshot: () => navigationSnapshot,
      refresh: async () => {
        if (mode === 'navigation') navigationSnapshot = await scanVault(vault, [])
      },
    } as unknown as ActiveVault
    const alternateRemote = 'fixture/isolated-mdx-b'
    const alternateRoot = join(dirname(vault), 'vault-b')
    await mkdir(join(alternateRoot, 'notes'), { recursive: true })
    await writeFile(join(alternateRoot, 'notes/probe.mdx'), '# Alternate isolated vault\n')
    await registry.add({
      remote: alternateRemote,
      path: alternateRoot,
      name: 'alternate-mdx',
      lastOpenedAt: '2026-01-01',
    })
    const alternateVault = {
      ...activeVault,
      remote: alternateRemote,
      root: alternateRoot,
      repo: { root: alternateRoot, log: async () => [] },
    } as unknown as ActiveVault
    const runtimes = new Map([
      [remote, activeVault],
      [alternateRemote, alternateVault],
    ])
    let active: ActiveVault | null = null
    const host = {
      active: () => active,
      get: (requested: string) => runtimes.get(requested) ?? null,
      prepare: async () => {}, // The fixture vault already exists and never syncs.
      open: async (requested: string) => {
        const selected = runtimes.get(requested)
        assert(selected, 'Unknown synthetic vault')
        return (active = selected)
      },
    } as unknown as VaultHost
    const router = createRouter({
      registry,
      session: github,
      host,
      mdxTrust: navigation?.trustStore ?? trustStore,
      mdxConsent: observedConsent,
      mdxCompiler: observedCompiler,
      mdxExecutionHost: navigation?.executionHost ?? executionHost,
      showPath: navigation?.showPath,
      mdxApplicationReady: () => mdxDocumentReady(),
      onMdxDiagnosticsInvalidate: (invalidate) => {
        retireDocument = invalidate
      },
      onMdxDiagnosticsClose: (close) => {
        closeRouter = close
      },
      onMdxResourcesChanged: (remote) => {
        if (!win || win.isDestroyed()) return
        const contents = win.webContents
        if (!authorizeSender({ sender: contents, senderFrame: contents.mainFrame })) return
        resourcePushes += 1
        contents.send(`plugin:${MDX_RESOURCE_EVENTS}`, { remote, name: 'changed', payload: null })
      },
      plugins: {
        reconcile: async () => {},
        invalidate: () => {},
        setDisplayed: () => {},
        syncBackground: async () => {},
        failures: () => ({}),
        scanClaimsFor: async () => [],
      },
      vaultRoot: dirname(vault),
      seed: async () => ({ written: [], merged: [], unchanged: [] }),
      openExternal:
        navigation?.openExternal ??
        (async () => {
          throw new Error('Fixture external navigation is disabled')
        }),
      trashItem: async () => {
        throw new Error('Fixture system trash is disabled')
      },
      showItemInFolder: () => {},
    })
    const observedRouter = new Proxy(router, {
      get(target, property, receiver) {
        if (property !== 'createCaller') return Reflect.get(target, property, receiver)
        return (context: Parameters<typeof router.createCaller>[0]) =>
          router.createCaller(context, {
            onError({ error, path }) {
              observeMdxFailure(diagnosticEvent, () => {
                if (path !== 'mdxTrust.compileModules') return null
                const code = error.code
                return {
                  event: 'procedure-error',
                  procedure: 'mdxTrust.compileModules',
                  classification: classifyMdxFailure(error),
                  code:
                    typeof code === 'string' &&
                    ['BAD_REQUEST', 'FORBIDDEN', 'NOT_FOUND', 'INTERNAL_SERVER_ERROR'].includes(
                      code,
                    )
                      ? code
                      : 'unknown',
                  ordinal: 0,
                  pending: pendingInspections,
                  elapsedMs: 0,
                }
              })
            },
          })
      },
    }) as typeof router
    registerIpc({
      router: observedRouter,
      rootFor: async (requested) => (requested === remote ? vault : null),
      authorizeSender,
    })
    const routes = router.createCaller({})
    invoke('smoke:router-races', () =>
      exerciseRouterNativeRaces({
        routes,
        remote,
        alternateRemote,
        rawOrigin: fixtureOrigins[0],
        source:
          "import '" +
          fixtureOrigins[0] +
          '/syv-ai/holi/' +
          fixtureSha +
          "/apps/desktop/scripts/fixtures/mdx-external/entry.js'\n",
        selectAccount: async (id) => {
          await selectAccount(id)
        },
        holdExternal: () => {
          assert.equal(inspectionHold, null)
          const held = { admitted: gate(), release: gate(), claimed: false }
          inspectionHold = held
          return {
            admitted: held.admitted.promise,
            release: () => {
              held.release.resolve()
              if (inspectionHold === held) inspectionHold = null
            },
          }
        },
      }),
    )
    invoke('smoke:start-error-page-race', (priorContext) => {
      assert(win && !win.isDestroyed() && !errorPageRace && typeof priorContext === 'string')
      errorPageRace = toEnvelope(exerciseErrorPage(win, routes.mdxTrust, priorContext))
      return true
    })
    invoke('smoke:error-page-result', () => errorPageRace)
    await routes.vaults.open({ remote })
    await createEditorWindow()
  })
  .catch(async (error) => {
    console.error('Packaged MDX fixture startup failed', error)
    try {
      await cleanupFixture()
    } catch (cleanupError) {
      console.error('Packaged MDX fixture cleanup failed', cleanupError)
    } finally {
      app.exit(1)
    }
  })
let quitReady = false
app.on('before-quit', (event) => {
  if (quitReady) return
  event.preventDefault()
  void cleanupFixture().then(
    async () => {
      if (cssQuitInspection) {
        cssQuitInspection.drained.resolve()
        await cssQuitInspection.inspected.promise
      }
      quitReady = true
      app.quit()
    },
    (error: unknown) => {
      console.error('Packaged MDX fixture cleanup failed', error)
      app.exit(1)
    },
  )
})

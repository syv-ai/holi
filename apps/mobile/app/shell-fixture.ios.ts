import type { VaultRelPath } from '@holi/shared/mobile-path-safety'
import { Application, File, Frame, knownFolders, Utils, type Page } from '@nativescript/core'
import { createGitHubCredentials } from './github-credentials'
import { createGitHubHttp, type NativeRequest } from './github-http'
import { listGitHubBranches, listGitHubRepositories } from './github-repositories'
import { createNativeCredentialStore } from './native-credentials.ios'
import { createNativeVaultAcquisition } from './native-vault-acquisition.ios'
import { createNativeVaultSelectionRegistry } from './vault-selection-settings.ios'
import { createNativeVaultRoot } from './native-vault-root.ios'
import { createNativeFiles } from './native-files.ios'
import { createVaultStorage } from './vault-storage'
import { createNotesBrowser } from './notes-browser'
import { createNoteDrafts } from './note-drafts'
import { createManagedWorkingCopyIOS } from './managed-working-copy.ios'
import { createShellView } from './shell'
import { createNoteAssistance } from './note-assistance'
import { createNoteAgentController } from './note-agent-controller'
import type { NoteAgentSession, NoteTool } from './note-agent'
import {
  createFoundationModelsNoteSession,
  foundationModelsAvailability,
  startFoundationModelsText,
  type FoundationModelsEvent,
} from './foundation-models.ios'
import { createMobileShell, type ShellDependencies } from './shell-model'
import { createNoteMetadata, type MetadataKeyValue } from './note-metadata'
import { utf8Encode } from './utf8'
import { noteMetadataSettings } from './note-metadata-settings.ios'

const runIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type FixtureConfig = {
  runId: string
  username: string
  password: string
  endpoints: Record<string, string>
}

function readFixtureConfig(runId: string): FixtureConfig | null {
  if (!runIdPattern.test(runId)) throw new Error('Invalid shell fixture runId')
  const file = `${knownFolders.documents().path}/shell-fixture-${runId}.json`
  if (!File.exists(file)) return null
  let value: unknown
  try {
    value = JSON.parse(File.fromPath(file).readTextSync())
  } catch {
    throw new Error('Invalid shell fixture configuration')
  }
  if (!value || typeof value !== 'object') throw new Error('Invalid shell fixture configuration')
  const config = value as Record<string, unknown>
  if (
    config.runId !== runId ||
    typeof config.username !== 'string' ||
    !config.username ||
    typeof config.password !== 'string' ||
    !config.password ||
    !config.endpoints ||
    typeof config.endpoints !== 'object' ||
    Array.isArray(config.endpoints)
  )
    throw new Error('Invalid shell fixture configuration')
  const endpoints: Record<string, string> = {}
  for (const [remote, endpoint] of Object.entries(config.endpoints)) {
    if (
      ![
        'fixture/vault',
        'fixture/shell',
        'fixture/missing',
        'fixture/cancel',
        'fixture/partial',
      ].includes(remote)
    )
      throw new Error('Invalid shell fixture configuration')
    if (typeof endpoint !== 'string') throw new Error('Invalid shell fixture configuration')
    let url: URL
    try {
      url = new URL(endpoint)
    } catch {
      throw new Error('Invalid shell fixture configuration')
    }
    if (
      url.protocol !== 'https:' ||
      url.hostname !== '127.0.0.1' ||
      !url.port ||
      !/^\d{1,5}$/.test(url.port) ||
      Number(url.port) > 65535 ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== `/${remote}.git`
    )
      throw new Error('Invalid shell fixture configuration')
    endpoints[remote] = endpoint
  }
  return { runId, username: config.username, password: config.password, endpoints }
}

export function createFixtureMobileShell() {
  const environment = NSProcessInfo.processInfo.environment
  const runId = environment.objectForKey('HOLI_MOBILE_SHELL_FIXTURE_RUN_ID') as string
  const mode = environment.objectForKey('HOLI_MOBILE_SHELL_FIXTURE_RESPONSE') as string | undefined
  const config = readFixtureConfig(runId)
  const offline = mode === 'offline' || mode?.startsWith('notes-')
  const agentFixture = mode === 'notes-agent-deterministic'
  const summaryFixture =
    agentFixture ||
    mode === 'notes-summary-deterministic' ||
    mode === 'notes-summary-deterministic-large'
  const summaryNative = mode === 'notes-summary-native'
  const summaryTimers = new Set<ReturnType<typeof setTimeout>>()
  const summaryEvidence: Array<{ event: string; detail?: string }> = []
  let summaryRequestSequence = 0
  const summaryRecord = (event: string, detail?: string) => {
    summaryEvidence.push({ event, ...(detail ? { detail } : {}) })
    recordEvidence(`note-summary-${mode}`, JSON.stringify(summaryEvidence))
  }
  const recordEvidence = (name: string, value: string) => {
    const file = File.fromPath(`${knownFolders.documents().path}/shell-${name}-${runId}.txt`)
    file.writeTextSync(value, (error) => {
      throw error
    })
  }
  if (environment.objectForKey('HOLI_MOBILE_SHELL_OBSERVE_FOCUS') === '1') {
    const observations: object[] = []
    const record = (notification?: NSNotification) => {
      const reported: unknown = notification?.userInfo?.objectForKey(
        UIAccessibilityFocusedElementKey,
      )
      const focused: unknown = UIAccessibilityFocusedElement(null)
      observations.push({
        voiceOver: UIAccessibilityIsVoiceOverRunning(),
        switchControl: UIAccessibilityIsSwitchControlRunning(),
        reported: reported instanceof UIView ? reported.accessibilityIdentifier : null,
        focused: focused instanceof UIView ? focused.accessibilityIdentifier : null,
      })
      recordEvidence(`native-focus-${mode ?? 'default'}`, JSON.stringify(observations))
    }
    record()
    Application.ios.addNotificationObserver(UIAccessibilityElementFocusedNotification, record)
  }
  let waitForCancelledBack = mode === 'notes-cancelled-back'
  const rejectOfflineNetwork = (): never => {
    recordEvidence('unexpected-network', 'attempted')
    throw new Error('Unexpected network request in offline fixture')
  }
  let checkoutUnavailable = mode === 'notes-checkout-unavailable-once'
  let metadataReadFault = mode === 'notes-metadata-read-once'
  let metadataWriteFault = mode === 'notes-metadata-write-once'
  let favouriteWriteFault = mode === 'notes-favourite-write-once'
  let releaseMoveCompletion: (() => void) | undefined
  let releaseDelayedRead: (() => void) | undefined
  let releaseSearchRead: (() => void) | undefined
  let searchReadStarted = false
  let searchReadFault = mode === 'notes-search-read-error-once'
  let searchEnumerationFault = mode === 'notes-search-enumeration-error-once'
  let navigationFaultArmed = false
  if (mode === 'notes-search-navigation-error-once') {
    const navigate = Frame.prototype.navigate
    Frame.prototype.navigate = function (
      this: Frame,
      entry: string | (() => Page) | Parameters<Frame['navigate']>[0],
    ) {
      if (navigationFaultArmed) {
        navigationFaultArmed = false
        Frame.prototype.navigate = navigate
        throw new Error('Disposable search navigation failure')
      }
      return Reflect.apply(navigate, this, [entry])
    }
  }
  let moveBackFaultArmed = false
  if (mode === 'notes-move-navigation-error-once') {
    const goBack = Frame.prototype.goBack
    Frame.prototype.goBack = function (this: Frame, ...args: Parameters<Frame['goBack']>) {
      if (moveBackFaultArmed) {
        moveBackFaultArmed = false
        Frame.prototype.goBack = goBack
        throw new Error('Disposable relocation navigation failure')
      }
      return Reflect.apply(goBack, this, args)
    }
  }
  let readFault = mode === 'notes-error-once'
  let movePublicationFault = mode === 'notes-move-refusal-once'
  let moveMetadataFault =
    mode === 'notes-move-metadata-once' || mode === 'notes-move-metadata-pending-once'
  let moveCompleted = false
  let staleMove = mode === 'notes-move-stale-once'
  const movePublications: Array<{ from: string; to: string }> = []
  let notePublishFault = mode === 'notes-save-error-once'
  const fixtureFiles = createNativeFiles({
    onFault: (relative) => {
      if (movePublicationFault && /^move-[0-9a-f-]+\.json$/i.test(relative)) {
        movePublicationFault = false
        return 'stage-write'
      }
      if (notePublishFault && relative === 'Editing.md') {
        notePublishFault = false
        return 'stage-write'
      }
      return undefined
    },
  })
  const metadataSettings: MetadataKeyValue & {
    remove(key: string): void
    keys(): string[]
  } = {
    get(key) {
      if (metadataReadFault && key.includes('note-metadata')) {
        metadataReadFault = false
        throw new Error('Disposable metadata read failure')
      }
      return noteMetadataSettings.get(key)
    },
    set(key, value) {
      if (moveMetadataFault && moveCompleted && key.includes('note-metadata')) {
        moveMetadataFault = false
        throw new Error('Disposable relocation metadata failure')
      }
      if (metadataWriteFault) {
        metadataWriteFault = false
        throw new Error('Disposable metadata write failure')
      }
      if (favouriteWriteFault) {
        const previous = noteMetadataSettings.get(key)
        const favourites = previous ? JSON.parse(previous).favourites : []
        if (JSON.stringify(favourites) !== JSON.stringify(JSON.parse(value).favourites)) {
          favouriteWriteFault = false
          throw new Error('Disposable favourite write failure')
        }
      }
      noteMetadataSettings.set(key, value)
    },
    remove(key) {
      noteMetadataSettings.remove(key)
    },
    keys() {
      return noteMetadataSettings.keys()
    },
  }
  const credentials = () =>
    createGitHubCredentials(createNativeCredentialStore({ runId, slot: 'primary' }))
  const fixtureRoot = `${knownFolders.documents().path}/vaults/fixture/shell`
  const identity = HoliManagedIdentity.alloc().init()
  const shellEndpoint = config?.endpoints['fixture/shell']
  if (!shellEndpoint) throw new Error('Fixture shell Git endpoint is unavailable')
  const identityError = new interop.Reference<NSError>()
  let record = identity.readIdentityAtRootError(fixtureRoot, identityError)
  if (!record && identityError.value?.code === 2)
    record = identity.createIdentityAtRootRemoteBranchEndpointError(
      fixtureRoot,
      'fixture/shell',
      'main',
      shellEndpoint,
      new interop.Reference<NSError>(),
    )
  if (
    !record ||
    !identity.identityMatchesRemoteBranchEndpointError(
      record,
      'fixture/shell',
      'main',
      shellEndpoint,
      new interop.Reference<NSError>(),
    )
  )
    throw new Error('Could not bind the shell checkout identity')
  const registry = createNativeVaultSelectionRegistry()
  const remembered = registry.list()
  if (!remembered.length || !registry.selected())
    registry.activate({ remote: 'fixture/shell', branch: 'main' })
  const acquisition = createNativeVaultAcquisition({
    registry,
    credential: () => (offline ? rejectOfflineNetwork() : credentials().readToken()),
    workingCopy: (selection, token) => {
      if (checkoutUnavailable && selection.remote === 'fixture/vault') {
        checkoutUnavailable = false
        throw new Error('Disposable checkout unavailable')
      }
      const endpoint = config?.endpoints[selection.remote]
      if (selection.remote === 'fixture/shell' && endpoint)
        return createManagedWorkingCopyIOS(selection, token, {
          endpoint,
          username: config!.username,
          runId,
        })
      if (!config || !endpoint) throw new Error('Fixture acquisition endpoint is unavailable')
      return createManagedWorkingCopyIOS(selection, token, {
        endpoint,
        username: config.username,
        runId,
      })
    },
  })
  let authRequestCount = 0
  let repositoryRequestCount = 0
  let branchRequestCount = 0
  let expiredRejected = false
  let expiredReauthorized = false
  const request: NativeRequest = async (options) => {
    if (offline) rejectOfflineNetwork()
    if (options.url.startsWith('https://api.github.com/')) {
      repositoryRequestCount += 1
      if (mode === 'error-once' && repositoryRequestCount === 1)
        throw new Error('Disposable GitHub response failure')
      if (mode === 'delayed') await new Promise((resolve) => setTimeout(resolve, 1500))
      const branchRequest = options.url.includes('/branches')
      if (branchRequest) branchRequestCount += 1
      const failureMode = mode?.endsWith('-once') ? mode.slice(0, -5) : mode
      const branchFailure =
        branchRequest && branchRequestCount === 1
          ? mode === 'branch-forbidden-once'
            ? 403
            : mode === 'branch-rate-limited-once'
              ? 429
              : 0
          : 0
      if (mode === 'expired' && !expiredReauthorized) expiredRejected = true
      const failure =
        branchFailure ||
        (mode === 'expired' && !expiredReauthorized ? 401 : 0) ||
        (mode?.endsWith('-once') && repositoryRequestCount > 1
          ? 0
          : failureMode === 'forbidden'
            ? 403
            : failureMode === 'rate-limited'
              ? 429
              : 0)
      if (failure)
        return {
          statusCode: failure,
          headers: failure === 429 ? { 'retry-after': '1' } : {},
          content: { toJSON: () => ({}) },
        } as Awaited<ReturnType<NativeRequest>>
      if (branchRequest) {
        const remote = options.url.match(/\/repos\/([^/]+\/[^/?]+)\/branches/)?.[1] ?? ''
        if (mode === 'empty-branches')
          return { statusCode: 200, headers: {}, content: { toJSON: () => [] } } as Awaited<
            ReturnType<NativeRequest>
          >
        const names = remote === 'fixture/missing' ? ['main', 'missing/mobile'] : ['main']
        const page = new URL(options.url).searchParams.get('page')
        const body = page === '2' ? ['review/mobile'] : names
        const headers =
          page === '2' || remote === 'fixture/missing'
            ? {}
            : {
                link: `<https://api.github.com/repositories/123456/branches?per_page=100&page=2>; rel="next"`,
              }
        return {
          statusCode: 200,
          headers,
          content: { toJSON: () => body.map((name) => ({ name })) },
        } as Awaited<ReturnType<NativeRequest>>
      }
      if (mode === 'empty')
        return { statusCode: 200, headers: {}, content: { toJSON: () => [] } } as Awaited<
          ReturnType<NativeRequest>
        >
      const remote =
        mode === 'missing-branch'
          ? 'missing'
          : mode === 'cancel'
            ? 'cancel'
            : mode === 'partial' || mode === 'partial-retry'
              ? 'partial'
              : 'vault'
      const page = new URL(options.url).searchParams.get('page')
      const body =
        page === '2'
          ? [
              {
                name: 'vault',
                full_name: 'fixture/vault',
                owner: { login: 'fixture', type: 'User' },
                private: true,
                default_branch: 'main',
                permissions: { push: true },
              },
            ]
          : [
              {
                name: 'readonly',
                full_name: 'fixture/readonly',
                owner: { login: 'fixture', type: 'User' },
                private: true,
                default_branch: 'main',
                permissions: { push: false },
              },
              {
                name: 'shell',
                full_name: 'fixture/shell',
                owner: { login: 'fixture', type: 'User' },
                private: true,
                default_branch: 'main',
                permissions: { push: true },
              },
            ]
      if (
        mode === 'missing-branch' ||
        mode === 'cancel' ||
        mode === 'partial' ||
        mode === 'partial-retry'
      ) {
        const repository = remote
        return {
          statusCode: 200,
          headers: {},
          content: {
            toJSON: () => [
              {
                name: repository,
                full_name: `fixture/${repository}`,
                owner: { login: 'fixture', type: 'User' },
                private: true,
                default_branch: 'main',
                permissions: { push: true },
              },
            ],
          },
        } as Awaited<ReturnType<NativeRequest>>
      }
      const next = 'https://api.github.com/user/repos?per_page=100&sort=pushed&page=2'
      return {
        statusCode: 200,
        headers: page === '2' ? {} : { link: `<${next}>; rel="next"` },
        content: { toJSON: () => body },
      } as Awaited<ReturnType<NativeRequest>>
    }
    authRequestCount += 1
    if (mode === 'error-once' && authRequestCount === 1)
      throw new Error('Disposable GitHub response failure')
    if (mode === 'expired' && expiredRejected && options.url.endsWith('/login/oauth/access_token'))
      expiredReauthorized = true
    const payload = options.url.endsWith('/login/device/code')
      ? {
          device_code: 'fixture-device-code',
          user_code: 'HOLI-1034',
          verification_uri: 'https://github.com/login/device',
          expires_in: 900,
          interval: 5,
        }
      : mode === 'waiting'
        ? { error: 'authorization_pending' }
        : {
            access_token: config?.password ?? 'fixture-acceptance-token',
            token_type: 'bearer',
            scope: 'repo',
          }
    return {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      content: { toJSON: () => payload },
    } as Awaited<ReturnType<NativeRequest>>
  }
  const http = createGitHubHttp(request)
  const roots = createNativeVaultRoot()
  const fixtureStorage = createVaultStorage(
    fixtureFiles,
    {
      remote: 'fixture/shell',
      root: roots('fixture/shell', false),
    },
    { createParents: false },
  )
  const metadataRegistry = new Map<string, ReturnType<typeof createNoteMetadata>>()
  const metadataFor = (remote: string) => {
    const key = remote.toLowerCase()
    let metadata = metadataRegistry.get(key)
    if (!metadata) {
      metadata = createNoteMetadata(metadataSettings, remote)
      metadataRegistry.set(key, metadata)
    }
    return metadata
  }
  const fixtureStorages = new Map<string, ReturnType<typeof createVaultStorage>>([
    ['fixture/shell', fixtureStorage],
  ])
  const fixtureDraftRegistry = new Map<string, ReturnType<typeof createNoteDrafts>>()
  let releaseSide: (() => void) | undefined
  const delayedSide = environment.objectForKey('HOLI_RETAINED_DELAY') === '1'
  let delayNextSide = delayedSide
  let retainedInspectionCount = 0
  const retainedChange = environment.objectForKey('HOLI_RETAINED_CHANGE') === '1'
  const retainedUnrelated = environment.objectForKey('HOLI_RETAINED_UNRELATED') === '1'
  const storageFor = (remote: string) => {
    let storage = fixtureStorages.get(remote)
    if (!storage) {
      storage = createVaultStorage(
        fixtureFiles,
        { remote, root: roots(remote, false) },
        { createParents: false },
      )
      fixtureStorages.set(remote, storage)
    }
    return storage
  }
  const relocationStorage = (storage: ReturnType<typeof createVaultStorage>, remote: string) => ({
    ...storage,
    async move(...args: Parameters<typeof storage.move>) {
      const moved = await storage.move(...args)
      movePublications.push({ from: args[0], to: args[1] })
      recordEvidence(`move-publications-${mode ?? 'default'}`, JSON.stringify(movePublications))
      moveCompleted = true
      if (mode === 'notes-move-navigation-error-once') moveBackFaultArmed = true
      if (
        mode === 'notes-move-completion-overlay' &&
        remote === 'fixture/shell' &&
        args[0] === 'Overlay move.md'
      ) {
        recordEvidence('move-completion-overlay', 'durable-waiting-for-settings')
        const frame = Frame.topmost()
        if (!frame) throw new Error('Missing fixture frame')
        await new Promise<void>((resolve) => {
          let settled = false
          const finish = () => {
            if (settled) return
            settled = true
            frame.off(Frame.navigatedToEvent, watch)
            releaseMoveCompletion = undefined
            resolve()
          }
          const watch = () => {
            if (frame.currentPage?.automationText !== 'mobile-settings') return
            recordEvidence('move-completion-overlay', 'settings-arrived')
            finish()
          }
          releaseMoveCompletion = finish
          frame.on(Frame.navigatedToEvent, watch)
          watch()
        })
      }
      return moved
    },
  })
  const workingCopyFor = (selection: { remote: string; branch: string }) => {
    const token = () => credentials().readToken() ?? undefined
    const endpoint = config?.endpoints[selection.remote]
    if (!config || !endpoint) throw new Error('Fixture working-copy endpoint is unavailable')
    return createManagedWorkingCopyIOS(
      { ...selection, root: roots(selection.remote, false) },
      token,
      { endpoint, username: config.username, runId },
    )
  }
  const draftsFor = (selection: { remote: string; branch: string }) => {
    const draftKey = JSON.stringify([selection.remote.toLowerCase(), selection.branch])
    let drafts = fixtureDraftRegistry.get(draftKey)
    if (!drafts) {
      drafts = createNoteDrafts({
        ...selection,
        storage: relocationStorage(storageFor(selection.remote), selection.remote),
        settings: metadataSettings,
        metadataFor: () => metadataFor(selection.remote),
        recoverBeforeCheckpoint: async () => {
          await workingCopyFor(selection).reopen()
        },
        commitWorkingCopy: (metadata) => workingCopyFor(selection).commitLocal(metadata),
        fetchWorkingCopy: (options) => workingCopyFor(selection).fetch(options),
        publishWorkingCopy: (metadata, options) =>
          workingCopyFor(selection).publish(metadata, options),
        integrateFetched: (metadata) => workingCopyFor(selection).integrateFetched(metadata),
        workingCopyStatus: () => workingCopyFor(selection).status(),
        inspectMerge: async () => {
          const inspection = await workingCopyFor(selection).inspectMerge()
          releaseSide?.()
          releaseSide = undefined
          if (inspection && retainedUnrelated && retainedInspectionCount++ === 0)
            await storageFor(selection.remote).create(
              'retained-unrelated.txt',
              utf8Encode('unrelated work'),
            )
          return inspection
        },
        readMergeSide: async (mergeId, path, side) => {
          const result = await workingCopyFor(selection).readMergeSide(mergeId, path, side)
          if (delayNextSide && side === 'theirs') {
            delayNextSide = false
            await new Promise<void>((resolve) => {
              releaseSide = resolve
              setTimeout(resolve, 30000)
            })
          }
          return result
        },
        captureMergeResult: (mergeId) => workingCopyFor(selection).captureMergeResult(mergeId),
        acknowledgeMerge: async (mergeId, entries) => {
          const acknowledgment = await workingCopyFor(selection).acknowledgeMerge(mergeId, entries)
          if (retainedChange) {
            const storage = storageFor(selection.remote)
            const current = await storage.read('main.md')
            await storage.save('main.md', utf8Encode('Changed result'), current.revision)
          }
          return acknowledgment
        },
        completeMerge: (mergeId, acknowledgmentId, metadata) =>
          workingCopyFor(selection).completeMerge(mergeId, acknowledgmentId, metadata),
        abortMerge: (mergeId) => workingCopyFor(selection).abortMerge(mergeId),
      })
      fixtureDraftRegistry.set(draftKey, drafts)
    }
    return drafts
  }
  const dependencies: ShellDependencies = {
    credentials,
    authOptions: { clientId: 'fixture-client-id', fetch: http.deviceAuth },
    openUrl: async (url) => {
      if (offline) rejectOfflineNetwork()
      const endpoint = config?.endpoints['fixture/vault']
      if (url !== 'https://github.com/login/device' || !endpoint) return false
      return Utils.openUrlAsync(new URL('/fixture/drop.git/shell-verification', endpoint).href)
    },
    restoreVault: () => acquisition.restore(),
    openVault: async (selection) => {
      if (selection.remote === 'fixture/vault') {
        releaseSide?.()
        releaseSide = undefined
      }
      if (checkoutUnavailable && selection.remote === 'fixture/vault')
        await new Promise((resolve) => setTimeout(resolve, 8000))
      return acquisition.open(selection)
    },
    listVaults: () => acquisition.list(),
    listRepositories: async (signal) => {
      const token = credentials().readToken()
      if (!token) throw new Error('Sign in required')
      return listGitHubRepositories({ token, fetch: http.repositories, signal })
    },
    listBranches: async (remote, signal) => {
      const token = credentials().readToken()
      if (!token) throw new Error('Sign in required')
      return listGitHubBranches({ remote, token, fetch: http.branches, signal })
    },
    acquireVault: (selection, signal) => acquisition.acquire(selection, { signal }),
    syncFor: draftsFor,
    notesFor: (selection) => {
      const storage = storageFor(selection.remote)
      let releaseCreateCompletion: (() => void) | undefined
      const notesStorage = {
        async create(path: VaultRelPath, bytes: Uint8Array) {
          const created = await storage.create(path, bytes)
          if (
            mode !== 'notes-create-completion-overlay' ||
            selection.remote !== 'fixture/shell' ||
            path !== 'overlay note.md'
          )
            return created
          recordEvidence('create-completion-overlay', 'durable-waiting-for-settings')
          const frame = Frame.topmost()
          if (!frame) throw new Error('Missing fixture frame')
          await new Promise<void>((resolve) => {
            let settled = false
            const finish = () => {
              if (settled) return
              settled = true
              frame.off(Frame.navigatedToEvent, watch)
              releaseCreateCompletion = undefined
              resolve()
            }
            const watch = () => {
              if (frame.currentPage?.automationText !== 'mobile-settings') return
              recordEvidence('create-completion-overlay', 'settings-arrived')
              finish()
            }
            releaseCreateCompletion = finish
            frame.on(Frame.navigatedToEvent, watch)
            if (frame.currentPage?.automationText === 'mobile-settings') watch()
          })
          return created
        },
        async entries() {
          if (selection.remote !== 'fixture/shell') releaseSearchRead?.()
          const entries = await storage.entries()
          if (selection.remote === 'fixture/vault') releaseDelayedRead?.()
          return entries
        },
        async readBounded(path: VaultRelPath, maxBytes: number) {
          return storage.readBounded(path, maxBytes)
        },
        async read(path: VaultRelPath) {
          if (readFault && selection.remote === 'fixture/shell' && path === 'Note 01.md') {
            readFault = false
            throw new Error('Disposable note read failure')
          }
          const document = await storage.read(path)
          if (
            waitForCancelledBack &&
            selection.remote === 'fixture/shell' &&
            path === 'Note 01.md'
          ) {
            waitForCancelledBack = false
            const frame = Frame.topmost()
            const source = frame?.currentPage?.ios as UIViewController | undefined
            if (!frame || !source) throw new Error('Missing fixture note controller')
            await new Promise<void>((resolve) => {
              const watch = () => {
                const attach = () => {
                  const transition = source.transitionCoordinator
                  if (!transition?.initiallyInteractive) return false
                  return transition.animateAlongsideTransitionCompletion(
                    () => {},
                    (context) => {
                      if (!context.cancelled) return
                      frame.off(Frame.navigatingToEvent, watch)
                      resolve()
                    },
                  )
                }
                if (!attach()) void Promise.resolve().then(attach)
              }
              frame.on(Frame.navigatingToEvent, watch)
            })
          }
          if (
            mode === 'notes-delayed-read' &&
            selection.remote === 'fixture/shell' &&
            path === 'Note 02.md'
          ) {
            recordEvidence('delayed-read', 'waiting')
            await new Promise<void>((resolve) => {
              releaseDelayedRead = resolve
            })
            releaseDelayedRead = undefined
            recordEvidence('delayed-read', 'completed')
          }
          return document
        },
      }
      const drafts = draftsFor(selection)
      const coordinator = drafts
      const browser = createNotesBrowser(
        notesStorage,
        () => metadataFor(selection.remote),
        coordinator.open,
        {
          async move(from, to) {
            if (staleMove && from === 'Stale move.md') {
              staleMove = false
              const saved = await storage.read(from)
              await storage.save(
                from,
                utf8Encode('Externally changed stale body.\n'),
                saved.revision,
              )
            }
            return coordinator.move(from, to)
          },
          retryMoveRecovery: coordinator.retryMoveRecovery,
        },
      )
      let disposed = false
      return {
        ...browser,
        async search(query: string, signal?: { readonly aborted: boolean }) {
          releaseSearchRead?.()
          const term = query.trim().toLowerCase()
          const scan = createNotesBrowser({
            async entries() {
              if (searchEnumerationFault && term === 'needle body') {
                searchEnumerationFault = false
                throw new Error('Disposable search enumeration failure')
              }
              return notesStorage.entries()
            },
            async readBounded(path, maxBytes) {
              return notesStorage.readBounded(path, maxBytes)
            },
            async read(path) {
              if (searchReadFault && term === 'searchable.md' && path === 'Searchable.md') {
                searchReadFault = false
                throw new Error('Disposable search note read failure')
              }
              const delay =
                mode === 'notes-search-delayed-read' &&
                term === 'needle body' &&
                selection.remote === 'fixture/shell' &&
                path === 'Searchable.md' &&
                !searchReadStarted
              if (delay) searchReadStarted = true
              const document = await notesStorage.read(path)
              if (delay) {
                recordEvidence('search-delayed-read', 'read-complete-waiting-delivery')
                if (!disposed && !signal?.aborted) {
                  await new Promise<void>((resolve) => {
                    const timer = setTimeout(resolve, 15000)
                    releaseSearchRead = () => {
                      clearTimeout(timer)
                      resolve()
                    }
                  })
                  releaseSearchRead = undefined
                }
                recordEvidence('search-delayed-read', 'completed')
              }
              return document
            },
          })
          try {
            const result = await scan.search(query, {
              get aborted() {
                return disposed || Boolean(signal?.aborted)
              },
            })
            if (mode === 'notes-search-navigation-error-once' && term === 'searchable.md')
              navigationFaultArmed = true
            return result
          } finally {
            scan.dispose()
          }
        },
        dispose() {
          disposed = true
          for (const timer of summaryTimers) clearTimeout(timer)
          summaryTimers.clear()
          releaseSearchRead?.()
          releaseCreateCompletion?.()
          releaseMoveCompletion?.()
          browser.dispose()
        },
      }
    },
  }
  const summary =
    summaryFixture || summaryNative
      ? createNoteAssistance(
          summaryFixture
            ? {
                availability: () => 'available',
                start(prompt, onEvent) {
                  const requestId = `fixture-summary-${++summaryRequestSequence}`
                  const requestTimers = new Set<ReturnType<typeof setTimeout>>()
                  let terminal = false
                  let cancelling = false
                  const explanation = prompt.startsWith('Explain the selected passage')
                  const output = explanation
                    ? `Simulated explanation output: ${prompt}`
                    : `Simulated summary: ${(prompt.split('\n\n').at(-1) ?? '').slice(0, 24)}`
                  const schedule = (
                    delay: number,
                    event: { kind: 'snapshot' | 'complete'; text: string } | { kind: 'cancelled' },
                  ) => {
                    const timer = setTimeout(() => {
                      summaryTimers.delete(timer)
                      requestTimers.delete(timer)
                      if (terminal) return
                      if (event.kind !== 'snapshot') terminal = true
                      onEvent({ ...event, requestId } as FoundationModelsEvent)
                    }, delay)
                    summaryTimers.add(timer)
                    requestTimers.add(timer)
                  }
                  summaryRecord('start')
                  schedule(120, {
                    kind: 'snapshot',
                    text: output,
                  })
                  schedule(320, {
                    kind: 'snapshot',
                    text: explanation ? output : 'Simulated summary: revised fixture text.',
                  })
                  if (summaryRequestSequence === 1)
                    schedule(520, {
                      kind: 'complete',
                      text: explanation
                        ? output
                        : 'Simulated summary: revised fixture text.\n'.repeat(30),
                    })
                  return {
                    cancel() {
                      if (terminal || cancelling) return
                      cancelling = true
                      for (const timer of requestTimers) {
                        clearTimeout(timer)
                        summaryTimers.delete(timer)
                      }
                      requestTimers.clear()
                      summaryRecord('cancel')
                      schedule(0, { kind: 'cancelled' })
                    },
                  }
                },
              }
            : {
                availability() {
                  const reason = foundationModelsAvailability()
                  summaryRecord('availability-probe', reason)
                  return reason
                },
                start(prompt, onEvent) {
                  summaryRecord('native-request-start')
                  const request = startFoundationModelsText(prompt, (event) => {
                    summaryRecord(
                      `native-${event.kind}`,
                      event.kind === 'error' ? event.code : undefined,
                    )
                    onEvent(event)
                  })
                  return {
                    cancel() {
                      summaryRecord('native-request-cancel')
                      request.cancel()
                    },
                  }
                },
              },
        )
      : undefined
  if (agentFixture) {
    const probe = createFoundationModelsNoteSession()
    probe.start(
      '',
      async () => {
        throw new Error('Unexpected tool')
      },
      (event) => {
        if (event.kind === 'error' && NSThread.isMainThread)
          recordEvidence('agent-bridge', 'refused')
        probe.dispose()
      },
    )
  }
  const agent = agentFixture
    ? createNoteAgentController(
        (): NoteAgentSession => ({
          start(prompt, tool, onEvent) {
            let cancelled = false
            const run = async () => {
              if (cancelled) return
              if (/improve/i.test(prompt)) {
                const source = await tool({ kind: 'read' })
                if (cancelled) return
                const replacement = `${source.slice(source.indexOf('\n') + 1).trimEnd()}

Improved fixture passage.`
                const proposal = await tool({ kind: 'propose', replacement } satisfies NoteTool)
                if (cancelled) return
                onEvent({ kind: 'snapshot', text: proposal })
                onEvent({ kind: 'complete', text: proposal })
                return
              }
              const source = await tool({ kind: 'read' })
              if (cancelled) return
              const result = `Selected text: ${source.slice(source.indexOf('\n') + 1)}`
              onEvent({ kind: 'snapshot', text: result })
              onEvent({ kind: 'complete', text: result })
            }
            void run().catch(() => {
              if (!cancelled) onEvent({ kind: 'error' })
            })
            return {
              cancel() {
                cancelled = true
              },
            }
          },
          dispose() {},
        }),
        () => '',
        (prompt, onEvent) => {
          const cancelled = { value: false }
          const text = `Simulated vault answer: ${prompt.includes('Nested source fixture.') ? 'The nested note is in Projects.' : 'No supported passage.'}`
          void Promise.resolve().then(() => {
            if (!cancelled.value)
              onEvent({
                kind: 'complete',
                text,
                requestId: 'fixture-vault-answer',
              } as FoundationModelsEvent)
          })
          return {
            cancel: () => {
              cancelled.value = true
            },
          }
        },
      )
    : undefined
  if (summary || agent) {
    const foreground = (value: string) => {
      const root = Application.getRootView()?.nativeViewProtected as UIView | undefined
      if (root) root.accessibilityValue = value
      summaryRecord('foreground', value)
    }
    Application.ios.addNotificationObserver(UIApplicationDidBecomeActiveNotification, () =>
      foreground('active'),
    )
    Application.ios.addNotificationObserver(UIApplicationWillResignActiveNotification, () =>
      foreground('inactive'),
    )
  }
  summary?.subscribe((state) => summaryRecord('state', state.phase))
  Application.on(Application.suspendEvent, () => {
    if (summary) summaryRecord('suspend')
    summary?.invalidate()
    agent?.dismiss()
    void Promise.all(
      [...fixtureDraftRegistry.values()].map((coordinator) => coordinator.flushAll()),
    )
  })
  return createShellView((publish) => createMobileShell(dependencies, publish), summary, agent)
}

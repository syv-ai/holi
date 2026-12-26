import { createCancellation, type DeviceAuthOptions } from './device-auth'
type ShellSignal = ReturnType<typeof createCancellation>['signal']
import type { createGitHubCredentials } from './github-credentials'
import type { VaultSelection } from './vault-selection-registry'
import type { GitHubRepository } from './github-repositories'
import {
  isAcquisitionCancelled,
  type RetainedMergeInspection,
  type RetainedMergeSide,
  type RetainedMergeSideRead,
} from './working-copy'

type Credentials = ReturnType<typeof createGitHubCredentials>
export type ShellState = {
  credentialAvailable: boolean
  credentialError?: string
  auth: 'idle' | 'starting' | 'waiting'
  code?: string
  verificationUri?: string
  authError?: string
  vault: VaultSelection | null
  vaultLoading: boolean
  vaultError?: string
  screen: 'vaults' | 'repositories' | 'branches' | 'notes' | 'settings'
  browser?: import('./notes-browser').NotesBrowser | null
  remembered: VaultSelection[]
  repositories: GitHubRepository[]
  branches: string[]
  repository?: GitHubRepository
  branch?: string
  discoveryLoading: boolean
  discoveryError?: string
  acquisitionLoading: boolean
  acquisitionCancelling: boolean
  acquisitionError?: string
  syncStatus:
    | 'unknown'
    | 'pending'
    | 'syncing'
    | 'offline'
    | 'cancelled'
    | 'conflict'
    | 'permission'
    | 'complete'
  syncRunning: boolean
  retainedMerge?: RetainedMergeInspection
  retainedMergeLoading: boolean
  retainedMergeError?: string
  retainedMergeSide?: { path: string; side: RetainedMergeSide; value: RetainedMergeSideRead }
}
export type ShellDependencies = {
  credentials: () => Credentials
  authOptions: DeviceAuthOptions
  openUrl(url: string): Promise<boolean>
  restoreVault(): Promise<VaultSelection | null>
  openVault(selection: VaultSelection): Promise<VaultSelection | null>
  listVaults(): VaultSelection[]
  listRepositories(signal: ShellSignal): Promise<GitHubRepository[]>
  listBranches(remote: string, signal: ShellSignal): Promise<string[]>
  acquireVault(selection: VaultSelection, signal: ShellSignal): Promise<VaultSelection>
  notesFor(selection: VaultSelection): import('./notes-browser').NotesBrowser
  syncFor?(selection: VaultSelection): ReturnType<typeof import('./note-drafts').createNoteDrafts>
}

export function createMobileShell(deps: ShellDependencies, publish: (state: ShellState) => void) {
  let state: ShellState = {
    credentialAvailable: false,
    auth: 'idle',
    vault: null,
    vaultLoading: true,
    screen: 'vaults',
    browser: null,
    remembered: [],
    repositories: [],
    branches: [],
    discoveryLoading: false,
    acquisitionLoading: false,
    acquisitionCancelling: false,
    syncStatus: 'unknown',
    syncRunning: false,
    retainedMergeLoading: false,
  }
  let generation = 0
  let restoreGeneration = 0
  let openingVault = false
  let activeCredentials: Credentials | undefined
  let discoveryGeneration = 0
  let discoveryController: ReturnType<typeof createCancellation> | undefined
  let acquisitionController: ReturnType<typeof createCancellation> | undefined
  let acquisitionPromise: Promise<void> | undefined
  let syncController: ReturnType<typeof createCancellation> | undefined
  let syncPromise: Promise<void> | undefined
  let syncGeneration = 0
  let mergeGeneration = 0
  let selectionGeneration = 0
  let disposed = false
  const switchBusy = () => openingVault || state.acquisitionLoading || state.syncRunning
  const emit = () => {
    if (!disposed)
      publish({
        ...state,
        remembered: state.remembered.map((selection) => ({ ...selection })),
        repositories: state.repositories.map((repository) => ({
          ...repository,
          owner: { ...repository.owner },
        })),
        branches: [...state.branches],
        repository: state.repository
          ? { ...state.repository, owner: { ...state.repository.owner } }
          : undefined,
        vault: state.vault ? { ...state.vault } : null,
      })
  }
  const invalidate = () => {
    generation++
    state = { ...state, auth: 'idle', code: undefined, verificationUri: undefined }
    return generation
  }
  const selectionKey = (selection: VaultSelection) =>
    JSON.stringify([selection.remote.toLowerCase(), selection.branch])
  const observeSync = async (selection: VaultSelection) => {
    const request = ++syncGeneration
    const key = selectionKey(selection)
    const previous = state.syncStatus
    state = { ...state, syncStatus: 'unknown' }
    emit()
    try {
      const coordinator = deps.syncFor?.(selection)
      if (!coordinator) return
      const status = await coordinator.workingCopyStatus?.()
      const pending = coordinator.hasPendingDrafts() || !!status?.changes.length
      if (
        request !== syncGeneration ||
        disposed ||
        !state.vault ||
        selectionKey(state.vault) !== key
      )
        return
      state = {
        ...state,
        syncStatus: status?.merge
          ? 'conflict'
          : pending
            ? 'pending'
            : previous === 'complete'
              ? 'complete'
              : 'unknown',
      }
    } catch {
      if (
        request === syncGeneration &&
        !disposed &&
        state.vault &&
        selectionKey(state.vault) === key
      )
        state = { ...state, syncStatus: 'pending' }
    }
    emit()
  }
  const invalidateMergeInspection = () => {
    mergeGeneration++
    state = {
      ...state,
      retainedMerge: undefined,
      retainedMergeLoading: false,
      retainedMergeError: undefined,
      retainedMergeSide: undefined,
    }
  }
  const activateVault = (vault: VaultSelection) => {
    selectionGeneration++
    invalidateMergeInspection()
    const sameVault = state.vault?.remote === vault.remote && state.vault.branch === vault.branch
    const browser = sameVault && state.browser ? state.browser : deps.notesFor(vault)
    const previous = state.browser
    state = {
      ...state,
      syncStatus: sameVault ? state.syncStatus : 'unknown',
      vault,
      browser,
      screen: 'notes',
      vaultLoading: false,
    }
    if (previous !== browser) previous?.dispose()
    void observeSync(vault)
  }
  const syncVault = async () => {
    const selection = state.vault
    if (!selection || disposed || switchBusy() || !deps.syncFor) return
    const key = selectionKey(selection)
    const coordinator = deps.syncFor(selection)
    const controller = (syncController = createCancellation())
    const request = ++syncGeneration
    invalidateMergeInspection()
    state = { ...state, syncRunning: true, syncStatus: 'syncing' }
    emit()
    const promise = coordinator
      .sync(
        {
          message: 'Sync mobile vault',
          author: { name: 'Holi Mobile', email: 'mobile@localhost' },
        },
        { signal: controller.signal },
      )
      .then((result) => {
        if (
          request !== syncGeneration ||
          disposed ||
          !state.vault ||
          selectionKey(state.vault) !== key
        )
          return
        const pending = result.pending || coordinator.hasPendingDrafts()
        state = {
          ...state,
          syncStatus: pending ? 'pending' : 'complete',
        }
      })
      .catch((error: unknown) => {
        if (
          request !== syncGeneration ||
          disposed ||
          !state.vault ||
          selectionKey(state.vault) !== key
        )
          return
        const failure =
          typeof error === 'object' && error !== null && 'syncFailure' in error
            ? (error as { syncFailure?: string }).syncFailure
            : undefined
        state = {
          ...state,
          syncStatus: isAcquisitionCancelled(error)
            ? 'cancelled'
            : failure === 'conflict'
              ? 'conflict'
              : failure === 'transport'
                ? 'offline'
                : failure === 'permission'
                  ? 'permission'
                  : 'pending',
        }
      })
      .finally(() => {
        if (syncController === controller) syncController = undefined
        if (request === syncGeneration && !disposed) {
          state = { ...state, syncRunning: false }
          emit()
        }
        if (syncPromise === promise) syncPromise = undefined
      })
    syncPromise = promise
    await promise
  }
  const cancelSync = () => {
    if (!syncController) return
    syncController.abort()
  }
  const inspectRetainedMerge = async () => {
    const selection = state.vault
    if (!selection || disposed) return null
    const coordinator = deps.syncFor?.(selection)
    if (!coordinator) return null
    const key = selectionKey(selection)
    const selected = ++selectionGeneration
    const request = ++mergeGeneration
    const syncRequest = syncGeneration
    state = {
      ...state,
      retainedMerge: undefined,
      retainedMergeLoading: true,
      retainedMergeError: undefined,
      retainedMergeSide: undefined,
    }
    emit()
    try {
      const merge = await coordinator.inspectMerge()
      if (
        request !== mergeGeneration ||
        selected !== selectionGeneration ||
        syncRequest !== syncGeneration ||
        disposed ||
        !state.vault ||
        selectionKey(state.vault) !== key ||
        (merge &&
          (merge.remote.toLowerCase() !== selection.remote.toLowerCase() ||
            merge.branch !== selection.branch))
      )
        return null
      state = { ...state, retainedMerge: merge ?? undefined, retainedMergeLoading: false }
      emit()
      return merge
    } catch {
      if (
        request === mergeGeneration &&
        selected === selectionGeneration &&
        syncRequest === syncGeneration &&
        !disposed &&
        state.vault &&
        selectionKey(state.vault) === key
      ) {
        state = {
          ...state,
          retainedMergeLoading: false,
          retainedMergeError: 'Retained merge evidence could not be read.',
        }
        emit()
      }
      return null
    }
  }
  const readRetainedMergeSide = async (path: string, side: RetainedMergeSide) => {
    const selection = state.vault
    const merge = state.retainedMerge
    if (!selection || !merge || disposed) return null
    const conflict = merge.conflicts.find(
      (item) => item.base?.path === path || item.ours?.path === path || item.theirs?.path === path,
    )
    if (!conflict) return null
    const coordinator = deps.syncFor?.(selection)
    if (!coordinator) return null
    const key = selectionKey(selection)
    const selected = selectionGeneration
    const request = mergeGeneration
    const syncRequest = syncGeneration
    const mergeIdentity = JSON.stringify([
      merge.id,
      merge.nativeId,
      merge.headOID,
      merge.incomingOID,
      merge.baseOID,
    ])
    try {
      const value = await coordinator.readMergeSide(merge.id, path, side)
      if (
        request !== mergeGeneration ||
        selected !== selectionGeneration ||
        syncRequest !== syncGeneration ||
        disposed ||
        !state.vault ||
        selectionKey(state.vault) !== key ||
        !state.retainedMerge ||
        JSON.stringify([
          state.retainedMerge.id,
          state.retainedMerge.nativeId,
          state.retainedMerge.headOID,
          state.retainedMerge.incomingOID,
          state.retainedMerge.baseOID,
        ]) !== mergeIdentity
      )
        return null
      state = { ...state, retainedMergeSide: { path, side, value } }
      emit()
      return value
    } catch {
      if (
        request === mergeGeneration &&
        selected === selectionGeneration &&
        syncRequest === syncGeneration &&
        !disposed &&
        state.vault &&
        selectionKey(state.vault) === key &&
        state.retainedMerge &&
        JSON.stringify([
          state.retainedMerge.id,
          state.retainedMerge.nativeId,
          state.retainedMerge.headOID,
          state.retainedMerge.incomingOID,
          state.retainedMerge.baseOID,
        ]) === mergeIdentity
      ) {
        state = { ...state, retainedMergeError: 'Retained merge side could not be read.' }
        emit()
      }
      return null
    }
  }
  const restore = async () => {
    if (switchBusy()) return
    const request = ++restoreGeneration
    state = { ...state, vaultLoading: true, vaultError: undefined }
    emit()
    try {
      const remembered = deps.listVaults()
      if (request === restoreGeneration) state = { ...state, remembered }
    } catch {
      if (request === restoreGeneration)
        state = { ...state, vaultError: 'Saved vault list could not be read. Retry.' }
    }
    try {
      const credential = deps.credentials().readToken()
      if (request === restoreGeneration)
        state = { ...state, credentialAvailable: Boolean(credential), credentialError: undefined }
    } catch {
      if (request === restoreGeneration)
        state = {
          ...state,
          credentialAvailable: false,
          credentialError:
            'GitHub credential could not be read. Check this device’s Keychain access.',
        }
    }
    try {
      const vault = await deps.restoreVault()
      if (request === restoreGeneration && !disposed) {
        if (vault) activateVault(vault)
        else state = { ...state, screen: 'vaults', vaultLoading: false }
      }
    } catch {
      if (request === restoreGeneration)
        state = {
          ...state,
          vaultLoading: false,
          vaultError: 'Saved vault could not be reopened. Retry to check its local checkout.',
        }
    }
    emit()
  }
  const signIn = async () => {
    const request = invalidate()
    state = { ...state, auth: 'starting', authError: undefined }
    emit()
    try {
      if (!deps.authOptions.clientId.trim())
        throw new Error(
          'GitHub sign-in is not configured in this build. Install a configured build to sign in; saved vaults remain available offline.',
        )
      const credentials = (activeCredentials = deps.credentials())
      const pending = credentials.authorize(deps.authOptions)
      const session = await pending
      if (disposed || request !== generation) return
      state = {
        ...state,
        auth: 'waiting',
        code: session.userCode,
        verificationUri: session.verificationUri,
      }
      emit()
      await session.wait()
      if (disposed || request !== generation) return
      state = {
        ...state,
        credentialAvailable: true,
        auth: 'idle',
        code: undefined,
        verificationUri: undefined,
      }
      emit()
    } catch {
      if (disposed || request !== generation) return
      state = {
        ...state,
        auth: 'idle',
        authError: 'GitHub sign-in failed. Check your connection and try again.',
      }
      emit()
    }
  }
  const openVerification = async () => {
    const request = generation
    const uri = state.verificationUri
    if (!uri || !safeVerificationUrl(uri)) {
      state = { ...state, authError: 'GitHub returned an unsafe verification link.' }
      emit()
      return
    }
    try {
      const opened = await deps.openUrl(uri)
      if (!opened) throw new Error()
      if (request === generation) {
        state = { ...state, authError: undefined }
        emit()
      }
    } catch {
      if (request !== generation || disposed) return
      state = {
        ...state,
        authError:
          'Could not open GitHub. Open github.com/login/device in your browser and enter the code.',
      }
      emit()
    }
  }
  const cancel = () => {
    invalidate()
    try {
      activeCredentials?.cancelAuthorization()
    } catch {
      state = { ...state }
    }
    activeCredentials = undefined
    emit()
  }
  const invalidateDiscovery = () => {
    discoveryGeneration++
    discoveryController?.abort()
    discoveryController = undefined
    state = { ...state, discoveryLoading: false }
  }
  const showRepositories = async () => {
    if (switchBusy()) return
    invalidateDiscovery()
    const request = discoveryGeneration
    const controller = (discoveryController = createCancellation())
    state = { ...state, screen: 'repositories', discoveryLoading: true, discoveryError: undefined }
    emit()
    try {
      const token = deps.credentials().readToken()
      if (!token) throw new Error('Sign in to GitHub to browse repositories.')
      const repositories = await deps.listRepositories(controller.signal)
      if (request !== discoveryGeneration || disposed) return
      state = { ...state, repositories, discoveryLoading: false }
    } catch (error) {
      if (request !== discoveryGeneration || disposed) return
      state = { ...state, discoveryLoading: false, discoveryError: discoveryMessage(error) }
    }
    emit()
  }
  const chooseRepository = async (remote: string) => {
    if (switchBusy() || state.discoveryLoading) return
    const existing = state.remembered.find(
      (selection) => selection.remote.toLowerCase() === remote.toLowerCase(),
    )
    if (existing) {
      await openVault(existing)
      return
    }
    const repository = state.repositories.find((entry) => entry.remote === remote)
    if (!repository || !repository.canPush || state.discoveryLoading) return
    invalidateDiscovery()
    const request = discoveryGeneration
    const controller = (discoveryController = createCancellation())
    state = {
      ...state,
      screen: 'branches',
      repository,
      branch: undefined,
      branches: [],
      discoveryLoading: true,
      discoveryError: undefined,
    }
    emit()
    try {
      const token = deps.credentials().readToken()
      if (!token) throw new Error('Sign in to GitHub to browse branches.')
      const branches = await deps.listBranches(remote, controller.signal)
      if (request !== discoveryGeneration || disposed) return
      const branch = branches.includes(repository.defaultBranch)
        ? repository.defaultBranch
        : undefined
      state = { ...state, branches, branch, discoveryLoading: false }
    } catch (error) {
      if (request !== discoveryGeneration || disposed) return
      state = { ...state, discoveryLoading: false, discoveryError: discoveryMessage(error) }
    }
    emit()
  }
  const signOut = async () => {
    if (openingVault) return
    invalidateDiscovery()
    if (acquisitionController) {
      state = { ...state, acquisitionCancelling: true }
      acquisitionController.abort()
      emit()
      await acquisitionPromise
    }
    if (syncController) {
      syncController.abort()
      await syncPromise
    }
    invalidate()
    try {
      const credentials = activeCredentials ?? deps.credentials()
      credentials.signOut()
      activeCredentials = undefined
      state = {
        ...state,
        credentialAvailable: false,
        screen: state.screen === 'settings' ? 'settings' : state.browser ? 'notes' : 'vaults',
        repositories: [],
        branches: [],
        repository: undefined,
        branch: undefined,
        discoveryError: undefined,
        discoveryLoading: false,
        credentialError: undefined,
        authError: undefined,
      }
    } catch {
      state = {
        ...state,
        credentialAvailable: true,
        credentialError: 'Could not remove the GitHub credential. Retry sign-out.',
      }
    }
    emit()
  }
  const chooseBranch = (branch: string) => {
    if (state.branches.includes(branch) && !state.discoveryLoading && !switchBusy())
      state = { ...state, branch }
    emit()
  }
  const acquireVault = async () => {
    if (!state.repository || !state.branch || switchBusy() || state.discoveryLoading) return
    selectionGeneration++
    invalidateMergeInspection()
    const repository = { ...state.repository, owner: { ...state.repository.owner } }
    const branch = state.branch
    ++restoreGeneration
    state = { ...state, vaultLoading: false }
    const controller = (acquisitionController = createCancellation())
    state = {
      ...state,
      acquisitionLoading: true,
      acquisitionCancelling: false,
      acquisitionError: undefined,
    }
    emit()
    const promise = deps
      .acquireVault({ remote: repository.remote, branch }, controller.signal)
      .then((vault) => {
        let remembered = state.remembered
        let vaultError = state.vaultError
        try {
          remembered = deps.listVaults()
          vaultError = undefined
        } catch {
          vaultError = 'Saved vault list could not be read. Retry.'
        }
        state = {
          ...state,
          acquisitionError: undefined,
          remembered,
          vaultError,
          repository: undefined,
          branches: [],
          branch: undefined,
          repositories: [],
          discoveryError: undefined,
        }
        if (vault && !disposed) {
          try {
            activateVault(vault)
          } catch {
            state = {
              ...state,
              screen: 'vaults',
              vaultError: 'Vault was acquired but its notes browser could not be opened. Retry.',
            }
          }
        }
      })
      .catch((error) => {
        if (disposed) return
        state = {
          ...state,
          acquisitionError: isAcquisitionCancelled(error)
            ? undefined
            : 'Vault could not be acquired. Check access and retry.',
        }
      })
      .finally(() => {
        state = { ...state, acquisitionLoading: false, acquisitionCancelling: false }
        acquisitionController = undefined
        acquisitionPromise = undefined
        emit()
      })
    acquisitionPromise = promise
    await promise
  }
  const cancelAcquisition = () => {
    if (acquisitionController) {
      state = { ...state, acquisitionCancelling: true }
      acquisitionController.abort()
      emit()
    }
  }
  const backToRepositories = () => {
    if (switchBusy()) return
    invalidateDiscovery()
    state = {
      ...state,
      screen: 'repositories',
      repository: undefined,
      branches: [],
      branch: undefined,
      discoveryError: undefined,
    }
    emit()
  }
  const closePicker = () => {
    if (switchBusy() && state.screen !== 'settings') return
    invalidateDiscovery()
    state = {
      ...state,
      screen: state.vault && state.browser ? 'notes' : 'vaults',
      repository: undefined,
      branches: [],
      branch: undefined,
      discoveryError: undefined,
    }
    emit()
  }
  const openVault = async (selection: VaultSelection): Promise<VaultSelection | null> => {
    if (switchBusy() || disposed) return null
    invalidateDiscovery()
    const snapshot = { remote: selection.remote, branch: selection.branch }
    if (
      state.browser &&
      state.vault?.remote === snapshot.remote &&
      state.vault.branch === snapshot.branch
    ) {
      state = { ...state, screen: 'notes', vaultError: undefined }
      emit()
      return { ...snapshot }
    }
    ++restoreGeneration
    selectionGeneration++
    invalidateMergeInspection()
    openingVault = true
    state = { ...state, screen: 'vaults', vaultLoading: true, vaultError: undefined }
    emit()
    try {
      const vault = await deps.openVault(snapshot)
      if (disposed) return null
      if (!vault) throw new Error()
      activateVault(vault)
      return vault
    } catch {
      if (!disposed)
        state = {
          ...state,
          vaultError: 'Vault could not be opened. Retry to reopen the saved checkout.',
        }
      return null
    } finally {
      openingVault = false
      state = { ...state, vaultLoading: false }
      emit()
    }
  }
  const showVaults = () => {
    if (switchBusy()) return
    invalidateDiscovery()
    state = { ...state, screen: 'vaults', repository: undefined, branches: [], branch: undefined }
    emit()
  }
  const showSettings = () => {
    if (openingVault || state.acquisitionLoading) return
    invalidateDiscovery()
    state = { ...state, screen: 'settings' }
    emit()
    if (state.vault && !state.syncRunning) void observeSync(state.vault)
  }
  const closeSecondary = () => {
    if (state.screen === 'settings' || state.screen === 'vaults') closePicker()
  }
  return {
    restore,
    showVaults,
    showSettings,
    closeSecondary,
    showRepositories,
    chooseRepository,
    chooseBranch,
    acquireVault,
    cancelAcquisition,
    syncVault,
    cancelSync,
    inspectRetainedMerge,
    readRetainedMergeSide,
    backToRepositories,
    closePicker,
    signIn,
    cancel,
    openVerification,
    signOut,
    openVault,
    getState: () => ({
      ...state,
      remembered: state.remembered.map((selection) => ({ ...selection })),
      repositories: state.repositories.map((repository) => ({
        ...repository,
        owner: { ...repository.owner },
      })),
      branches: [...state.branches],
      repository: state.repository
        ? { ...state.repository, owner: { ...state.repository.owner } }
        : undefined,
      vault: state.vault ? { ...state.vault } : null,
    }),
    dispose() {
      invalidateDiscovery()
      ++restoreGeneration
      if (acquisitionController) acquisitionController.abort()
      if (syncController) syncController.abort()
      ++syncGeneration
      state.browser?.dispose()
      state = { ...state, browser: null }
      invalidate()
      try {
        activeCredentials?.cancelAuthorization()
      } catch {
        state = { ...state }
      }
      activeCredentials = undefined
      disposed = true
    },
  }
}

function discoveryMessage(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  if (code === 'unauthorized') return 'GitHub sign-in expired. Sign in again and refresh.'
  if (code === 'forbidden' || code === 'not-found')
    return 'Repository is unavailable or access was denied. Refresh and retry.'
  if (code === 'rate-limited') return 'GitHub is rate limiting requests. Wait and refresh.'
  if (code === 'cancelled') return 'Request cancelled. Refresh to try again.'
  return error instanceof Error && error.message.startsWith('Sign in')
    ? error.message
    : 'Repositories or branches could not be loaded. Refresh and retry.'
}

function safeVerificationUrl(value: string) {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.hostname === 'github.com' &&
      url.port === '' &&
      url.username === '' &&
      url.password === '' &&
      url.pathname === '/login/device' &&
      url.search === '' &&
      url.hash === ''
    )
  } catch {
    return false
  }
}

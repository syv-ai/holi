import { createCancellation, type DeviceAuthOptions } from './device-auth'
type ShellSignal = ReturnType<typeof createCancellation>['signal']
import type { createGitHubCredentials } from './github-credentials'
import type { VaultSelection } from './vault-selection-registry'
import type { GitHubRepository } from './github-repositories'
import { isAcquisitionCancelled } from './working-copy'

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
  }
  let generation = 0
  let restoreGeneration = 0
  let activeCredentials: Credentials | undefined
  let discoveryGeneration = 0
  let discoveryController: ReturnType<typeof createCancellation> | undefined
  let acquisitionController: ReturnType<typeof createCancellation> | undefined
  let acquisitionPromise: Promise<void> | undefined
  let disposed = false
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
  const activateVault = (vault: VaultSelection) => {
    const sameVault = state.vault?.remote === vault.remote && state.vault.branch === vault.branch
    const browser = sameVault && state.browser ? state.browser : deps.notesFor(vault)
    const previous = state.browser
    state = { ...state, vault, browser, screen: 'notes', vaultLoading: false }
    if (previous !== browser) previous?.dispose()
  }
  const restore = async () => {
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
    if (acquisitionPromise || state.acquisitionCancelling) return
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
    if (acquisitionPromise || state.acquisitionCancelling || state.discoveryLoading) return
    const existing = state.remembered.find(
      (selection) => selection.remote.toLowerCase() === remote.toLowerCase(),
    )
    if (existing) {
      closePicker()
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
    invalidateDiscovery()
    if (acquisitionController) {
      state = { ...state, acquisitionCancelling: true }
      acquisitionController.abort()
      emit()
      await acquisitionPromise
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
    if (state.branches.includes(branch) && !state.discoveryLoading && !acquisitionPromise)
      state = { ...state, branch }
    emit()
  }
  const acquireVault = async () => {
    if (!state.repository || !state.branch || acquisitionPromise || state.discoveryLoading) return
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
    if (acquisitionPromise || state.acquisitionCancelling) return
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
    if (acquisitionPromise || state.acquisitionCancelling) return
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
    if (acquisitionPromise || state.acquisitionCancelling) return null
    const snapshot = { remote: selection.remote, branch: selection.branch }
    if (
      state.browser &&
      state.vault?.remote === snapshot.remote &&
      state.vault.branch === snapshot.branch
    ) {
      invalidateDiscovery()
      state = { ...state, screen: 'notes', vaultError: undefined }
      emit()
      return { ...state.vault }
    }
    const request = ++restoreGeneration
    state = { ...state, screen: 'vaults', vaultLoading: true, vaultError: undefined }
    emit()
    try {
      const vault = await deps.openVault(snapshot)
      if (!disposed && request === restoreGeneration) {
        if (vault) activateVault(vault)
        else
          state = {
            ...state,
            screen: 'vaults',
            vaultLoading: false,
            vaultError: 'Vault could not be opened. Retry to reopen the saved checkout.',
          }
        emit()
        return vault
      }
    } catch {
      if (request === restoreGeneration && !disposed)
        state = {
          ...state,
          vaultError: 'Vault could not be opened. Retry to reopen the saved checkout.',
        }
    }
    if (request === restoreGeneration && !disposed) state = { ...state, vaultLoading: false }
    emit()
    return null
  }
  const showVaults = () => {
    invalidateDiscovery()
    if (!acquisitionPromise && !state.acquisitionCancelling)
      state = { ...state, screen: 'vaults', repository: undefined, branches: [], branch: undefined }
    emit()
  }
  const showSettings = () => {
    invalidateDiscovery()
    if (!acquisitionPromise && !state.acquisitionCancelling)
      state = { ...state, screen: 'settings' }
    emit()
  }
  const closeSecondary = () => {
    if (state.screen === 'settings' || state.screen === 'vaults')
      state = { ...state, screen: state.vault && state.browser ? 'notes' : 'vaults' }
    emit()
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

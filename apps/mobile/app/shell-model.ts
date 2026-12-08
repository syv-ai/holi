import type { DeviceAuthOptions } from './device-auth'
import type { createGitHubCredentials } from './github-credentials'
import type { VaultSelection } from './vault-selection-registry'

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
}
export type ShellDependencies = {
  credentials: () => Credentials
  authOptions: DeviceAuthOptions
  openUrl(url: string): Promise<boolean>
  restoreVault(): Promise<VaultSelection | null>
  openVault?(selection: VaultSelection): Promise<VaultSelection | null>
}

export function createMobileShell(deps: ShellDependencies, publish: (state: ShellState) => void) {
  let state: ShellState = {
    credentialAvailable: false,
    auth: 'idle',
    vault: null,
    vaultLoading: true,
  }
  let generation = 0
  let restoreGeneration = 0
  let activeCredentials: Credentials | undefined
  let disposed = false
  const emit = () => {
    if (!disposed) publish({ ...state })
  }
  const invalidate = () => {
    generation++
    state = { ...state, auth: 'idle', code: undefined, verificationUri: undefined }
    return generation
  }
  const restore = async () => {
    const request = ++restoreGeneration
    state = { ...state, vaultLoading: true, vaultError: undefined }
    emit()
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
      if (request === restoreGeneration)
        state = { ...state, vault, vaultLoading: false, vaultError: undefined }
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
    } catch (error) {
      if (disposed || request !== generation) return
      state = {
        ...state,
        auth: 'idle',
        authError: error instanceof Error ? error.message : 'GitHub sign-in failed',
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
  const signOut = async () => {
    invalidate()
    try {
      const credentials = activeCredentials ?? deps.credentials()
      credentials.signOut()
      activeCredentials = undefined
      state = {
        ...state,
        credentialAvailable: false,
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
  const openVault = async (selection: VaultSelection) => {
    if (!deps.openVault) return
    const request = ++restoreGeneration
    state = { ...state, vaultLoading: true, vaultError: undefined }
    emit()
    try {
      const vault = await deps.openVault(selection)
      if (request === restoreGeneration) state = { ...state, vault, vaultError: undefined }
    } catch {
      if (request === restoreGeneration)
        state = {
          ...state,
          vaultError: 'Vault could not be opened. Retry to reopen the saved checkout.',
        }
    }
    if (request === restoreGeneration) state = { ...state, vaultLoading: false }
    emit()
  }
  return {
    restore,
    signIn,
    cancel,
    openVerification,
    signOut,
    openVault,
    getState: () => ({ ...state }),
    dispose() {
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

import { createCancellation, type DeviceAuthOptions } from './device-auth'
import { utf8Decode } from './utf8'
type ShellSignal = ReturnType<typeof createCancellation>['signal']
import type { createGitHubCredentials } from './github-credentials'
import type { VaultSelection } from './vault-selection-registry'
import type { GitHubRepository } from './github-repositories'
import {
  isAcquisitionCancelled,
  type RetainedMergeInspection,
  type RetainedMergeSide,
  type RetainedMergeSideRead,
  type MergeResultEntries,
  type WorkingCopyCommitMetadata,
} from './working-copy'

type Credentials = ReturnType<typeof createGitHubCredentials>
type RetainedMergeReview = {
  mergeId: string
  entries: MergeResultEntries
  omissions: readonly string[]
}
export type RetainedResolutionEditor = {
  getState(): import('./note-drafts').NoteDraftState
  change(source: string): void
  subscribe(listener: (state: import('./note-drafts').NoteDraftState) => void): () => void
  save(): Promise<void>
  detach(): void
}

type RetainedMergeSideContent =
  { kind: 'missing' } | { kind: 'text'; text: string } | { kind: 'binary' }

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
  recoveryRunning: boolean
  retainedMerge?: RetainedMergeInspection
  retainedMergeLoading: boolean
  mergeOutcome?: 'merged' | 'aborted'
  retainedMergeError?: string
  pendingMergeSide?: { path: string; side: RetainedMergeSide }
  retainedMergeSide?: {
    path: string
    side: RetainedMergeSide
    value: RetainedMergeSideRead
    content: RetainedMergeSideContent
  }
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
    recoveryRunning: false,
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
  let disposed = false
  let currentInspection: RetainedMergeInspection | undefined
  let resolutionGeneration = 0
  let currentReview: RetainedMergeReview | undefined
  let reviewGeneration = 0
  let acknowledgedReview: { review: RetainedMergeReview; acknowledgmentId: string } | undefined
  const invalidateReview = () => {
    ++reviewGeneration
    currentReview = undefined
    acknowledgedReview = undefined
  }
  const switchBusy = () =>
    openingVault || state.acquisitionLoading || state.syncRunning || state.recoveryRunning
  const copyMerge = (merge: RetainedMergeInspection): RetainedMergeInspection =>
    JSON.parse(JSON.stringify(merge))
  const copySide = (value: RetainedMergeSideRead): RetainedMergeSideRead =>
    value.present ? { ...value, bytes: new Uint8Array(value.bytes) } : { ...value }
  const classifySide = (value: RetainedMergeSideRead): RetainedMergeSideContent => {
    if (!value.present) return { kind: 'missing' }
    if (value.bytes.includes(0)) return { kind: 'binary' }
    try {
      const bytes = value.bytes
      let text = ''
      for (let start = 0; start < bytes.length;) {
        let end = Math.min(start + 16384, bytes.length)
        while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) {
          if (--end === start) return { kind: 'binary' }
        }
        text += utf8Decode(bytes.subarray(start, end))
        start = end
      }
      return { kind: 'text', text }
    } catch (error) {
      if (!(error instanceof URIError)) throw error
      return { kind: 'binary' }
    }
  }
  const getState = (): ShellState => ({
    ...state,
    retainedMerge: state.retainedMerge && copyMerge(state.retainedMerge),
    pendingMergeSide: state.pendingMergeSide && { ...state.pendingMergeSide },
    retainedMergeSide: state.retainedMergeSide && {
      ...state.retainedMergeSide,
      value: copySide(state.retainedMergeSide.value),
      content: { ...state.retainedMergeSide.content },
    },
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
  const emit = () => {
    if (!disposed) publish(getState())
  }
  const setRecoveryRunning = (recoveryRunning: boolean) => {
    state = { ...state, recoveryRunning }
    emit()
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
  const revokeResolutionEditor = () => {
    resolutionGeneration++
  }
  const invalidateMergeInspection = () => {
    revokeResolutionEditor()
    currentInspection = undefined
    invalidateReview()
    mergeGeneration++
    state = {
      ...state,
      retainedMerge: undefined,
      retainedMergeLoading: false,
      retainedMergeError: undefined,
      pendingMergeSide: undefined,
      retainedMergeSide: undefined,
    }
  }
  const activateVault = (vault: VaultSelection) => {
    invalidateMergeInspection()
    state = { ...state, mergeOutcome: undefined }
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
    state = { ...state, syncRunning: true, syncStatus: 'syncing', mergeOutcome: undefined }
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
  const inspectRetainedMerge = async (signal?: ShellSignal) => {
    const selection = state.vault
    if (
      !selection ||
      disposed ||
      state.vaultLoading ||
      switchBusy() ||
      !deps.syncFor ||
      signal?.aborted
    )
      return null
    invalidateMergeInspection()
    const request = mergeGeneration
    state = { ...state, retainedMergeLoading: true, mergeOutcome: undefined }
    const detach = () => {
      if (request !== mergeGeneration) return
      invalidateMergeInspection()
      emit()
    }
    signal?.addEventListener('abort', detach)
    try {
      emit()
      if (disposed || request !== mergeGeneration) return null
      const merge = await deps.syncFor(selection).inspectMerge()
      if (disposed || request !== mergeGeneration) return null
      if (merge && selectionKey(merge) !== selectionKey(selection))
        throw new Error('Unexpected merge selection')
      state = {
        ...state,
        retainedMerge: merge ? copyMerge(merge) : undefined,
        retainedMergeLoading: false,
      }
      const inspected = merge ? copyMerge(merge) : null
      currentInspection = inspected ?? undefined
      emit()
      return request === mergeGeneration ? inspected : null
    } catch {
      if (!disposed && request === mergeGeneration) {
        state = {
          ...state,
          retainedMergeLoading: false,
          retainedMergeError: 'Retained merge evidence could not be read.',
        }
        emit()
      }
      return null
    } finally {
      signal?.removeEventListener('abort', detach)
    }
  }
  const recoveryFor = (inspection: RetainedMergeInspection | undefined) => {
    const selection = state.vault
    if (
      !selection ||
      disposed ||
      state.vaultLoading ||
      switchBusy() ||
      !inspection ||
      inspection !== currentInspection ||
      inspection.id !== state.retainedMerge?.id ||
      selectionKey(inspection) !== selectionKey(selection)
    )
      return null
    return deps.syncFor?.(selection)
  }
  const beginReviewRequest = (
    inspection: RetainedMergeInspection,
    mergeId: string,
    selection: string,
    signal?: ShellSignal,
  ) => {
    invalidateReview()
    const request = reviewGeneration
    return () =>
      !disposed &&
      !signal?.aborted &&
      request === reviewGeneration &&
      inspection === currentInspection &&
      inspection.id === mergeId &&
      selectionKey(inspection) === selection &&
      !!state.vault &&
      selectionKey(state.vault) === selection
  }
  const reviewRetainedMerge = async (inspection: RetainedMergeInspection, signal?: ShellSignal) => {
    const coordinator = recoveryFor(inspection)
    const retained = state.retainedMerge
    if (!coordinator || !retained || signal?.aborted) return null
    const mergeId = retained.id
    const selection = selectionKey(retained)
    const attached = beginReviewRequest(inspection, mergeId, selection, signal)
    let review: RetainedMergeReview | undefined
    let failure: { error: unknown } | undefined
    try {
      setRecoveryRunning(true)
      if (!attached()) return null
      review = await coordinator.reviewMerge(mergeId)
    } catch (error) {
      failure = { error }
    } finally {
      setRecoveryRunning(false)
    }
    if (!attached()) return null
    if (failure) throw failure.error
    if (review?.mergeId !== mergeId) return null
    currentReview = review
    return review
  }
  const acknowledgeRetainedMerge = async (review: RetainedMergeReview, signal?: ShellSignal) => {
    const inspection = currentInspection
    const retained = state.retainedMerge
    if (
      signal?.aborted ||
      !inspection ||
      !retained ||
      !currentReview ||
      review !== currentReview ||
      review.mergeId !== retained.id
    )
      return false
    const mergeId = retained.id
    const selection = selectionKey(retained)
    const coordinator = recoveryFor(inspection)
    if (!coordinator) return false
    const attached = beginReviewRequest(inspection, mergeId, selection, signal)
    let receipt: Awaited<ReturnType<typeof coordinator.acknowledgeReviewedMerge>> | undefined
    let failure: { error: unknown } | undefined
    try {
      setRecoveryRunning(true)
      if (!attached() || review.mergeId !== mergeId) return false
      receipt = await coordinator.acknowledgeReviewedMerge(review)
    } catch (error) {
      failure = { error }
    } finally {
      setRecoveryRunning(false)
    }
    if (!attached() || review.mergeId !== mergeId) return false
    if (failure) throw failure.error
    if (!receipt || receipt.mergeId !== mergeId) return false
    acknowledgedReview = { review, acknowledgmentId: receipt.acknowledgmentId }
    return true
  }
  const settleRetainedMerge = async (
    operation: (mergeId: string) => Promise<unknown>,
    signal?: ShellSignal,
    review?: RetainedMergeReview,
    outcome?: 'merged' | 'aborted',
  ) => {
    const inspection = currentInspection
    const retained = state.retainedMerge
    if (!inspection || !retained || signal?.aborted) return false
    const mergeId = retained.id
    const selection = selectionKey(retained)
    invalidateReview()
    ++mergeGeneration
    state = { ...state, pendingMergeSide: undefined }
    revokeResolutionEditor()
    try {
      setRecoveryRunning(true)
      if (
        disposed ||
        currentInspection !== inspection ||
        inspection.id !== mergeId ||
        !state.vault ||
        selectionKey(inspection) !== selection ||
        selectionKey(state.vault) !== selection ||
        (review && review.mergeId !== mergeId) ||
        signal?.aborted
      )
        return false
      await operation(mergeId)
      if (disposed) return false
      invalidateMergeInspection()
      ++syncGeneration
      state = { ...state, syncStatus: 'unknown', mergeOutcome: outcome }
      return true
    } finally {
      setRecoveryRunning(false)
    }
  }
  const completeRetainedMerge = async (
    review: RetainedMergeReview,
    metadata: WorkingCopyCommitMetadata,
    signal?: ShellSignal,
  ) => {
    const consent = acknowledgedReview
    if (!consent || consent.review !== review || review.mergeId !== currentInspection?.id)
      return false
    const coordinator = recoveryFor(currentInspection)
    if (!coordinator) return false
    return settleRetainedMerge(
      (mergeId) => coordinator.completeMerge(mergeId, consent.acknowledgmentId, metadata),
      signal,
      review,
      'merged',
    )
  }
  const openRetainedMergeResolution = async (
    inspection: RetainedMergeInspection,
    path: string,
    signal?: ShellSignal,
  ): Promise<RetainedResolutionEditor | null> => {
    const coordinator = recoveryFor(inspection)
    if (!coordinator || signal?.aborted) return null
    const conflict = state.retainedMerge?.conflicts.find(
      (item) => item.base?.path === path && item.ours?.path === path && item.theirs?.path === path,
    )
    if (!conflict) return null
    revokeResolutionEditor()
    const request = resolutionGeneration
    const mergeId = inspection.id
    const attached = () => !signal?.aborted && request === resolutionGeneration && !disposed
    const assertAttached = () => {
      if (!attached()) throw new Error('Resolution editor is detached')
    }
    let editor: RetainedResolutionEditor | null = null
    let failure: { error: unknown } | undefined
    try {
      setRecoveryRunning(true)
      if (!attached() || mergeId !== currentInspection?.id) return null
      const handle = await coordinator.openResolution(mergeId, path)
      if (!attached() || mergeId !== currentInspection?.id) return null
      editor = {
        getState() {
          assertAttached()
          return handle.getState()
        },
        change(source) {
          assertAttached()
          if (switchBusy()) throw new Error('Recovery operation in progress')
          invalidateReview()
          handle.change(source)
        },
        async save() {
          assertAttached()
          if (switchBusy()) throw new Error('Recovery operation in progress')
          try {
            setRecoveryRunning(true)
            assertAttached()
            await handle.flush()
          } finally {
            setRecoveryRunning(false)
          }
        },
        subscribe(listener) {
          assertAttached()
          return handle.subscribe((draftState) => {
            if (attached()) listener({ ...draftState })
          })
        },
        detach() {
          if (attached()) revokeResolutionEditor()
        },
      }
    } catch (error) {
      failure = { error }
    } finally {
      setRecoveryRunning(false)
    }
    if (!attached() || mergeId !== currentInspection?.id) return null
    if (failure) throw failure.error
    return editor
  }
  const dismissRetainedMerge = (inspection: RetainedMergeInspection) => {
    if (!inspection || inspection !== currentInspection) return false
    invalidateMergeInspection()
    emit()
    return true
  }
  const abortRetainedMerge = async (inspection: RetainedMergeInspection, signal?: ShellSignal) => {
    const coordinator = recoveryFor(inspection)
    if (!coordinator) return false
    return settleRetainedMerge(
      (mergeId) => coordinator.abortMerge(mergeId),
      signal,
      undefined,
      'aborted',
    )
  }
  const readRetainedMergeResult = async (
    inspection: RetainedMergeInspection,
    path: string,
    signal?: ShellSignal,
  ): Promise<
    | { kind: 'missing' }
    | { kind: 'text'; text: string }
    | { kind: 'binary' }
    | { kind: 'structural' }
    | null
  > => {
    const coordinator = recoveryFor(inspection)
    const merge = state.retainedMerge
    if (!coordinator || !merge || signal?.aborted) return null
    if (
      !merge.conflicts.some((item) =>
        [item.base, item.ours, item.theirs].some((stage) => stage?.path === path),
      )
    )
      return null
    const request = ++mergeGeneration
    state = {
      ...state,
      pendingMergeSide: undefined,
      retainedMergeSide: undefined,
      retainedMergeError: undefined,
    }
    emit()
    if (disposed || signal?.aborted || request !== mergeGeneration) return null
    const selected = selectionKey(merge)
    try {
      const result = await coordinator.readMergeResult(merge.id, path)
      if (
        disposed ||
        signal?.aborted ||
        request !== mergeGeneration ||
        currentInspection !== inspection ||
        !state.vault ||
        selectionKey(state.vault) !== selected
      )
        return null
      return result
    } catch (error) {
      if (
        disposed ||
        signal?.aborted ||
        request !== mergeGeneration ||
        currentInspection !== inspection
      )
        return null
      throw error
    }
  }
  const readRetainedMergeSide = async (
    inspection: RetainedMergeInspection,
    path: string,
    side: RetainedMergeSide,
    signal?: ShellSignal,
  ) => {
    const coordinator = recoveryFor(inspection)
    const merge = state.retainedMerge
    if (!coordinator || !merge || signal?.aborted) return null
    if (
      !merge.conflicts.some(
        (item) =>
          item.base?.path === path || item.ours?.path === path || item.theirs?.path === path,
      )
    )
      return null
    const request = ++mergeGeneration
    const detach = () => {
      if (request !== mergeGeneration) return
      ++mergeGeneration
      state = {
        ...state,
        pendingMergeSide: undefined,
        retainedMergeSide: undefined,
        retainedMergeError: undefined,
      }
      emit()
    }
    signal?.addEventListener('abort', detach)
    state = {
      ...state,
      pendingMergeSide: { path, side },
      retainedMergeSide: undefined,
      retainedMergeError: undefined,
    }
    try {
      emit()
      if (disposed || request !== mergeGeneration) return null
      const value = await coordinator.readMergeSide(merge.id, path, side)
      if (disposed || request !== mergeGeneration) return null
      state = {
        ...state,
        pendingMergeSide: undefined,
        retainedMergeSide: { path, side, value: copySide(value), content: classifySide(value) },
      }
      emit()
      return request === mergeGeneration ? value : null
    } catch {
      if (!disposed && request === mergeGeneration) {
        state = {
          ...state,
          pendingMergeSide: undefined,
          retainedMergeError: 'Retained merge side could not be read.',
        }
        emit()
      }
      return null
    } finally {
      signal?.removeEventListener('abort', detach)
    }
  }
  const restore = async () => {
    if (switchBusy()) return
    const request = ++restoreGeneration
    invalidateMergeInspection()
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
    invalidateMergeInspection()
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
    if (state.screen === 'settings') invalidateMergeInspection()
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
    invalidateMergeInspection()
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
    invalidateMergeInspection()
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
    readRetainedMergeResult,
    openRetainedMergeResolution,
    dismissRetainedMerge,
    abortRetainedMerge,
    reviewRetainedMerge,
    acknowledgeRetainedMerge,
    completeRetainedMerge,
    backToRepositories,
    closePicker,
    signIn,
    cancel,
    openVerification,
    signOut,
    openVault,
    getState,
    dispose() {
      invalidateMergeInspection()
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

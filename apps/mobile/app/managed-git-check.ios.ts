import { Application, File, Label, knownFolders } from '@nativescript/core'
import { eachDescendant } from '@nativescript/core/ui/core/view-base'
import { createNativeVaultAcquisition } from './native-vault-acquisition.ios'
import { createCancellation } from './device-auth'
import { createNativeVaultSelectionRegistry } from './vault-selection-settings.ios'
import { createManagedWorkingCopyIOS } from './managed-working-copy.ios'
import { createVaultStorage } from './vault-storage'
import { nativeFiles } from './native-files.ios'
import { withVaultOperation } from './operation-gate'
import { createNativeWorkingCopyCommit } from './native-recovery.ios'
import { nativeWorkingCopy } from './native-working-copy.ios'
import { noteMetadataSettings } from './note-metadata-settings.ios'
import { createNoteDrafts } from './note-drafts'
import {
  commitWorkingCopy,
  prepareWorkingCopyTree,
  isAcquisitionCancelled,
  type MergeResultEntries,
  type WorkingCopyCommitMetadata,
} from './working-copy'

export async function runManagedGitCheck(
  runId: string,
  managedRequest?: Record<string, unknown>,
  suppliedCredential?: string,
) {
  const environment = NSProcessInfo.processInfo.environment
  const requestPath = environment.objectForKey('HOLI_MANAGED_GIT_REQUEST')
  const documents = knownFolders.documents().path
  if (
    !managedRequest &&
    (typeof requestPath !== 'string' || !requestPath.startsWith(`${documents}/`))
  )
    throw new Error('Missing owned managed Git request')
  const request = (managedRequest ??
    JSON.parse(File.fromPath(requestPath as string).readTextSync())) as {
    runId: string
    caseId: string
    action:
      | 'coordinator-acquire'
      | 'coordinator-open'
      | 'coordinator-restore'
      | 'coordinator-list'
      | 'acquire'
      | 'reopen'
      | 'fetch'
      | 'integrate'
      | 'integrate-fetched'
      | 'coordinator-integrate-fetched'
      | 'coordinator-fetch-and-integrate'
      | 'coordinator-publish-draft'
      | 'coordinator-draft-state'
      | 'coordinator-prepare-draft'
      | 'publish'
      | 'readonly-status'
      | 'offline-storage-recovery'
      | 'abort-merge'
      | 'acknowledge-merge'
      | 'complete-merge'
      | 'storage-read'
      | 'storage-save'
      | 'prepare-tree'
      | 'commit'
    target: { remote: string; root: string; branch: string }
    offlineCredential?: boolean
    failActivation?: boolean
    endpoint: string
    username: string
    mergeId?: string
    acknowledgmentId?: string
    resultEntries?: MergeResultEntries
    path?: string
    draftBody?: string
    retainedRemote?: string
    bytes?: number[]
    holdAt?: string
    holdPath?: string
    holdOccurrence?: number
    metadata?: WorkingCopyCommitMetadata
    failPublicationAt?: 'before-rename' | 'after-rename'
    cancelAt?:
      | 'prepared'
      | 'fetched'
      | 'authorized'
      | 'before-publication'
      | 'after-publication'
      | 'before-rename'
      | 'after-rename'
      | 'after-selection-activation'
  }
  if (
    request.runId !== runId ||
    !/^[a-z0-9-]{1,80}$/.test(request.caseId) ||
    ![
      'coordinator-acquire',
      'coordinator-open',
      'coordinator-restore',
      'coordinator-list',
      'acquire',
      'reopen',
      'fetch',
      'integrate',
      'integrate-fetched',
      'coordinator-integrate-fetched',
      'coordinator-fetch-and-integrate',
      'coordinator-publish-draft',
      'coordinator-draft-state',
      'coordinator-prepare-draft',
      'publish',
      'readonly-status',
      'offline-storage-recovery',
      'abort-merge',
      'acknowledge-merge',
      'complete-merge',
      'storage-read',
      'storage-save',
      'prepare-tree',
      'commit',
    ].includes(request.action) ||
    !request.target.root.startsWith(`${documents}/`) ||
    request.target.root.split('/').some((part) => part === '..') ||
    (request.holdPath !== undefined && typeof request.holdPath !== 'string') ||
    (request.holdOccurrence !== undefined &&
      (!Number.isSafeInteger(request.holdOccurrence) ||
        request.holdOccurrence < 1 ||
        request.holdOccurrence > 1000)) ||
    (request.cancelAt !== undefined &&
      ![
        'prepared',
        'fetched',
        'authorized',
        'before-publication',
        'after-publication',
        'before-rename',
        'after-rename',
        'after-selection-activation',
      ].includes(request.cancelAt))
  )
    throw new Error('Invalid managed Git request identity')
  const credential = suppliedCredential ?? environment.objectForKey('HOLI_MANAGED_GIT_CREDENTIAL')
  const offline = [
    'integrate-fetched',
    'coordinator-integrate-fetched',
    'coordinator-publish-draft',
    'coordinator-draft-state',
    'coordinator-prepare-draft',
  ].includes(request.action)
  if (!offline && (typeof credential !== 'string' || !credential))
    throw new Error('Missing fixture credential')
  const generation = environment.objectForKey('HOLI_ACCEPTANCE_GENERATION')
  const context = {
    runId,
    generation: typeof generation === 'string' ? Number(generation) : null,
    caseId: request.caseId,
    pid: NSProcessInfo.processInfo.processIdentifier,
    action: request.action,
  }
  const nativeCheckpoints: { phase: string; path: string }[] = []
  let cancellationTimer: ReturnType<typeof setInterval> | undefined
  let heartbeatTicks = 0
  let matchingCheckpoints = 0
  const checkpoint = (phase: string, path: string, paths?: Record<string, string>) => {
    const matches =
      request.holdAt === phase && (request.holdPath === undefined || request.holdPath === path)
    if (matches) matchingCheckpoints++
    const held = matches && matchingCheckpoints === (request.holdOccurrence ?? 1)
    const observedAt = Date.now()
    const holdDeadline = observedAt + 30000
    File.fromPath(`${documents}/managed-checkpoint-${runId}-${request.caseId}.json`).writeTextSync(
      JSON.stringify({
        ...context,
        root: request.target.root,
        mergeId: request.mergeId ?? null,
        acknowledgmentId: request.acknowledgmentId ?? null,
        phase,
        path,
        paths,
        held,
        occurrence: matchingCheckpoints,
        observedAt,
        holdDeadline,
      }),
      (error) => {
        if (error) throw error
      },
    )
    if (held) {
      while (Date.now() < holdDeadline) NSThread.sleepForTimeInterval(0.01)
      throw new Error('Owned integration checkpoint hold expired without host termination')
    }
  }
  const cancellation = createCancellation()
  let cancelled = false
  const markerPath = `${documents}/managed-cancel-${runId}-${request.caseId}.json`
  const cancellationMarker = markerPath
  let polling = false
  const cancel = () => {
    if (cancelled) return
    cancelled = true
    cancellation.abort()
  }
  cancellationTimer = setInterval(() => {
    heartbeatTicks++
    if (request.cancelAt === 'after-selection-activation') return
    if (polling) return
    polling = true
    try {
      if (File.exists(markerPath)) cancel()
    } finally {
      polling = false
    }
  }, 50)
  const cancelAt = (phase: string) => {
    if (request.cancelAt === phase) cancel()
  }
  try {
    if (
      request.action === 'coordinator-acquire' ||
      request.action === 'coordinator-open' ||
      request.action === 'coordinator-restore' ||
      request.action === 'coordinator-list'
    ) {
      const registry = createNativeVaultSelectionRegistry()
      let opened: ReturnType<typeof createManagedWorkingCopyIOS> | undefined
      let acquisitionPaths: Record<string, string> | undefined
      const coordinator = createNativeVaultAcquisition({
        registry: {
          ...registry,
          activate(selection) {
            if (request.failActivation) throw new Error('Controlled preference failure')
            registry.activate(selection)
            cancelAt('after-selection-activation')
          },
        },
        credential() {
          if (request.offlineCredential) throw new Error('Offline credential lookup refused')
          return credential
        },
        workingCopy(selection, token) {
          if (selection.root !== request.target.root)
            throw new Error('Unexpected native sandbox mapping')
          opened = createManagedWorkingCopyIOS(selection, token, {
            endpoint: request.endpoint,
            username: request.username,
            runId,
            async onCheckpoint(phase, paths) {
              acquisitionPaths = paths
              checkpoint(phase, '', paths)
              cancelAt(phase)
            },
            onPublicationCheckpoint(phase, path) {
              checkpoint(phase, path, acquisitionPaths)
              if (request.failPublicationAt === phase)
                throw new Error('Publication checkpoint failed')
              cancelAt(phase)
            },
          })
          return opened
        },
      })
      const selection =
        request.action === 'coordinator-acquire'
          ? await coordinator.acquire(request.target, { signal: cancellation.signal })
          : request.action === 'coordinator-open'
            ? await coordinator.open(request.target)
            : request.action === 'coordinator-restore'
              ? await coordinator.restore()
              : registry.selected()
      const identity = opened ? await opened.reopen() : undefined
      return {
        ...context,
        ok: true,
        selection,
        selections: coordinator.list(),
        identity,
        heartbeatTicks,
        cancelRequested: cancelled,
        cancelled: false,
      }
    }
    if (request.action === 'readonly-status') {
      const status = await createManagedWorkingCopyIOS(request.target, credential, {
        endpoint: request.endpoint,
        username: request.username,
        runId,
      }).status()
      return { ...context, ok: true, status }
    }
    if (request.action === 'offline-storage-recovery') {
      await withVaultOperation(nativeFiles, request.target.root, async () => undefined)
      const paths = await createVaultStorage(nativeFiles, request.target).list()
      return { ...context, ok: true, paths }
    }
    if (request.action === 'storage-read' || request.action === 'storage-save') {
      if (typeof request.path !== 'string') throw new Error('Missing storage path')
      const storage = createVaultStorage(nativeFiles, request.target)
      const document = await storage.read(request.path)
      if (request.action === 'storage-read')
        return { ...context, ok: true, document: { ...document, bytes: [...document.bytes] } }
      if (
        !Array.isArray(request.bytes) ||
        request.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
      )
        throw new Error('Invalid storage bytes')
      const saved = await storage.save(
        request.path,
        new Uint8Array(request.bytes),
        document.revision,
      )
      return { ...context, ok: true, document: { ...saved, bytes: [...saved.bytes] } }
    }
    if (request.action === 'prepare-tree') {
      const result = await prepareWorkingCopyTree(nativeFiles, nativeWorkingCopy, request.target)
      return { ...context, ok: true, result }
    }
    if (request.action === 'commit') {
      if (!request.metadata) throw new Error('Missing commit metadata')
      const result = await commitWorkingCopy(
        nativeFiles,
        { ...nativeWorkingCopy, ...createNativeWorkingCopyCommit() },
        request.target,
        request.metadata,
      )
      return { ...context, ok: true, result }
    }
    const coordinatorDraft = [
      'coordinator-integrate-fetched',
      'coordinator-fetch-and-integrate',
      'coordinator-publish-draft',
      'coordinator-draft-state',
      'coordinator-prepare-draft',
    ].includes(request.action)
    const fetchDraft = request.action === 'coordinator-fetch-and-integrate'
    const copy = createManagedWorkingCopyIOS(
      request.target,
      offline && !fetchDraft ? undefined : credential,
      {
        ...(coordinatorDraft && !fetchDraft
          ? {}
          : { endpoint: request.endpoint, username: request.username }),
        runId,
        async onCheckpoint(phase, paths) {
          checkpoint(phase, '', paths)
        },
        onNativeIntegrationCheckpoint(phase: string, path: string) {
          nativeCheckpoints.push({ phase, path })
          checkpoint(phase, path)
        },
      },
    )
    const display = (message: string) => {
      const root = Application.getRootView()
      if (!root) throw new Error('Missing native diagnostic view')
      let displayed = false
      eachDescendant(root, (view) => {
        if (
          view instanceof Label &&
          /^(Running compatibility checks|Persistent iOS acceptance session ready|Managed Git request|Note draft)/.test(
            view.text,
          )
        ) {
          view.text = message
          displayed = true
        }
        return true
      })
      if (!displayed) throw new Error('Missing native diagnostic status label')
    }
    if (request.action === 'coordinator-draft-state') {
      await copy.reopen()
      const status = await copy.status()
      display(
        `Note draft recovery: retained merge ${status.merge?.id ?? 'none'}\nOffline working files preserved`,
      )
      return { ...context, ok: true, status }
    }
    if (request.action === 'integrate') await copy.fetchAndIntegrate(request.metadata)
    else if (request.action === 'integrate-fetched') await copy.integrateFetched(request.metadata)
    else if (
      request.action === 'coordinator-prepare-draft' ||
      request.action === 'coordinator-integrate-fetched' ||
      request.action === 'coordinator-fetch-and-integrate' ||
      request.action === 'coordinator-publish-draft'
    ) {
      const preparing = request.action === 'coordinator-prepare-draft'
      const publishing = request.action === 'coordinator-publish-draft'
      if (preparing) await copy.reopen()
      const storage = createVaultStorage(nativeFiles, request.target)
      let saveRefused = false
      let checkpointIdentity: string | undefined
      const drafts = createNoteDrafts({
        remote: preparing
          ? (request.retainedRemote ?? request.target.remote)
          : request.target.remote,
        branch: request.target.branch,
        storage: preparing
          ? {
              ...storage,
              async save() {
                saveRefused = true
                throw new Error('Controlled draft publication refusal')
              },
            }
          : storage,
        settings: noteMetadataSettings,
        recoverBeforeCheckpoint: async () => {
          checkpointIdentity = (await copy.reopen()).nativeId
        },
        commitWorkingCopy: (metadata) => copy.commitLocal(metadata),
        integrateFetched: (metadata) => copy.integrateFetched(metadata),
        fetchWorkingCopy: (options) => copy.fetch(options),
        publishWorkingCopy: async (metadata, options) => {
          const marker = `${documents}/draft-publication-${runId}-${request.caseId}.json`
          const release = `${marker}.release`
          const receipt = JSON.stringify({ ...context, nativeId: checkpointIdentity })
          File.fromPath(marker).writeTextSync(receipt)
          try {
            const deadline = Date.now() + 10000
            while (!File.exists(release) && Date.now() < deadline)
              await new Promise<void>((resolve) => setTimeout(resolve, 25))
            if (!File.exists(release) || File.fromPath(release).readTextSync() !== receipt)
              throw new Error('Missing owned publication endpoint handoff')
            const publisher = createManagedWorkingCopyIOS(request.target, credential, {
              endpoint: request.endpoint,
              username: request.username,
              runId,
            })
            if ((await publisher.reopen()).nativeId !== checkpointIdentity)
              throw new Error('Working copy identity changed before publication')
            await publisher.publish(metadata, options)
          } finally {
            if (File.exists(marker)) File.fromPath(marker).removeSync()
            if (File.exists(release)) File.fromPath(release).removeSync()
          }
        },
      })
      if (preparing) {
        if (typeof request.path !== 'string' || typeof request.draftBody !== 'string')
          throw new Error('Missing draft preparation input')
        const draft = await drafts.open(request.path)
        draft.change(request.draftBody)
        await draft.flush().catch((error: unknown) => {
          if (!saveRefused) throw error
        })
        const state = draft.getState()
        if (
          !saveRefused ||
          !state.dirty ||
          state.saving ||
          state.durability !== 'durable-draft' ||
          !state.error
        )
          throw new Error('Draft preparation did not retain confirmed dirty work')
        return { ...context, ok: true, state }
      }
      if (
        !request.metadata ||
        request.draftBody !== undefined ||
        request.retainedRemote !== undefined
      )
        throw new Error('Invalid cold draft integration input')
      const result = publishing
        ? await drafts.publish(request.metadata, { signal: cancellation.signal })
        : request.action === 'coordinator-fetch-and-integrate'
          ? await drafts.fetchAndIntegrate(request.metadata, { signal: cancellation.signal })
          : await drafts.integrateFetched(request.metadata)
      const mergeId =
        'merge' in result &&
        result.merge &&
        typeof result.merge === 'object' &&
        'id' in result.merge
          ? String(result.merge.id)
          : undefined
      display(
        `Note draft checkpoint: ${result.checkpoint.commit.outcome}\n${publishing ? 'Managed publication complete' : mergeId ? `Retained merge ${mergeId}` : 'Fetched integration complete'}\nNewer draft pending: ${result.pending}`,
      )
      return { ...context, ok: true, result, nativeCheckpoints }
    } else if (request.action === 'abort-merge') {
      if (typeof request.mergeId !== 'string') throw new Error('Missing merge identity')
      await copy.abortMerge(request.mergeId)
    } else if (request.action === 'acknowledge-merge') {
      if (typeof request.mergeId !== 'string' || request.resultEntries === undefined)
        throw new Error('Missing merge resolution request')
      const result = await copy.acknowledgeMerge(request.mergeId, request.resultEntries)
      return { ...context, ok: true, result, nativeCheckpoints }
    } else if (request.action === 'complete-merge') {
      if (typeof request.mergeId !== 'string' || !request.metadata)
        throw new Error('Missing merge completion request')
      const result = await copy.completeMerge(
        request.mergeId,
        request.acknowledgmentId ?? '',
        request.metadata,
      )
      return { ...context, ok: true, result, nativeCheckpoints }
    } else if (request.action === 'publish' || request.action === 'fetch') {
      if (request.action === 'publish')
        await copy.publish(request.metadata, { signal: cancellation.signal })
      else await copy.fetch({ signal: cancellation.signal })
      return { ...context, ok: true, nativeCheckpoints, heartbeatTicks, cancelRequested: cancelled }
    } else {
      const binding = await copy[request.action]()
      return { ...context, ok: true, ...(binding ? { identity: binding } : {}) }
    }
    return { ...context, ok: true, nativeCheckpoints }
  } catch (error) {
    if (cancellationTimer) clearInterval(cancellationTimer)
    cancellationTimer = undefined
    const refusal = error instanceof Error && 'refusal' in error ? error.refusal : undefined
    const cancelled = isAcquisitionCancelled(error)
    return {
      ...context,
      ok: false,
      cancelled,
      heartbeatTicks,
      message: String(error),
      ...(refusal ? { refusal } : {}),
    }
  } finally {
    if (cancellationTimer) clearInterval(cancellationTimer)
    if (cancellationMarker && File.exists(cancellationMarker))
      File.fromPath(cancellationMarker).removeSync()
  }
}

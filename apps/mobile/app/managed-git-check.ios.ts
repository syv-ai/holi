import { File, knownFolders } from '@nativescript/core'
import { createManagedWorkingCopyIOS } from './managed-working-copy.ios'
import { createVaultStorage } from './vault-storage'
import { nativeFiles } from './native-files.ios'
import { withVaultOperation } from './operation-gate'
import { createNativeWorkingCopyCommit } from './native-recovery.ios'
import { nativeWorkingCopy } from './native-working-copy.ios'
import { commitWorkingCopy } from './working-copy'

/** Executes a run-correlated request from the disposable Simulator controller. */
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
      | 'acquire'
      | 'reopen'
      | 'fetch'
      | 'integrate'
      | 'publish'
      | 'readonly-status'
      | 'offline-storage-recovery'
      | 'abort-merge'
      | 'storage-read'
      | 'storage-save'
      | 'commit'
    target: { remote: string; root: string; branch: string }
    endpoint: string
    username: string
    mergeId?: string
    path?: string
    bytes?: number[]
    holdAt?: string
    holdPath?: string
    holdOccurrence?: number
    metadata?: { message: string; author: { name: string; email: string } }
  }
  if (
    request.runId !== runId ||
    !/^[a-z0-9-]{1,80}$/.test(request.caseId) ||
    ![
      'acquire',
      'reopen',
      'fetch',
      'integrate',
      'publish',
      'readonly-status',
      'offline-storage-recovery',
      'abort-merge',
      'storage-read',
      'storage-save',
      'commit',
    ].includes(request.action) ||
    !request.target.root.startsWith(`${documents}/`) ||
    request.target.root.split('/').some((part) => part === '..') ||
    (request.holdPath !== undefined && typeof request.holdPath !== 'string') ||
    (request.holdOccurrence !== undefined &&
      (!Number.isSafeInteger(request.holdOccurrence) ||
        request.holdOccurrence < 1 ||
        request.holdOccurrence > 1000))
  )
    throw new Error('Invalid managed Git request identity')
  const credential = suppliedCredential ?? environment.objectForKey('HOLI_MANAGED_GIT_CREDENTIAL')
  if (typeof credential !== 'string' || !credential) throw new Error('Missing fixture credential')
  const context = {
    runId,
    caseId: request.caseId,
    pid: NSProcessInfo.processInfo.processIdentifier,
    action: request.action,
  }
  const nativeCheckpoints: { phase: string; path: string }[] = []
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
      // Native observers are synchronous. A Promise here would return control to
      // native code and let publication finish before the host can kill it.
      while (Date.now() < holdDeadline) NSThread.sleepForTimeInterval(0.01)
      throw new Error('Owned integration checkpoint hold expired without host termination')
    }
  }
  try {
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
    const copy = createManagedWorkingCopyIOS(request.target, credential, {
      endpoint: request.endpoint,
      username: request.username,
      runId,
      async onCheckpoint(phase, paths) {
        checkpoint(phase, '', paths)
      },
      onNativeIntegrationCheckpoint(phase: string, path: string) {
        nativeCheckpoints.push({ phase, path })
        checkpoint(phase, path)
      },
    })
    if (request.action === 'integrate') await copy.fetchAndIntegrate(request.metadata)
    else if (request.action === 'abort-merge') {
      if (typeof request.mergeId !== 'string') throw new Error('Missing merge identity')
      await copy.abortMerge(request.mergeId)
    } else {
      const binding = await copy[request.action]()
      return { ...context, ok: true, ...(binding ? { identity: binding } : {}) }
    }
    return { ...context, ok: true, nativeCheckpoints }
  } catch (error) {
    const refusal = error instanceof Error && 'refusal' in error ? error.refusal : undefined
    return { ...context, ok: false, message: String(error), ...(refusal ? { refusal } : {}) }
  }
}

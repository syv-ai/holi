import { isRemote, isValidWorkingCopyBranch } from '@holi/shared/mobile-path-safety'
import {
  NativeGitFailure as TransportFailure,
  checkedNativeGit as checked,
  authorizeCommittedTree,
  integrateNativeWorkingCopy,
  abortNativeWorkingCopyMerge,
  acknowledgeNativeWorkingCopyMerge,
  completeNativeWorkingCopyMerge,
  inspectNativeWorkingCopyMerge,
  readNativeWorkingCopyMergeSide,
  captureNativeWorkingCopyMergeResult,
} from './native-integration.ios'
import { recoverGit } from './native-recovery.ios'
import { nativeWorkingCopy } from './native-working-copy.ios'
import { createNativeWorkingCopyCommit } from './native-recovery.ios'
import { mobileGitPathPolicy } from '@holi/shared/mobile-path-safety'
import { nativeFiles } from './native-files.ios'
import { recoverMoves } from './storage-move'
import { validateStoragePath } from './operation-gate'
import {
  createManagedWorkingCopy,
  createWorkingCopy,
  type ManagedWorkingCopyIdentity,
  type ManagedWorkingCopyNative,
  type AcquisitionSignal,
} from './working-copy'

type Checkpoint = 'prepared' | 'fetched' | 'authorized' | 'before-publication' | 'after-publication'
type Options = {
  endpoint?: string
  username?: string
  runId?: string
  onNativeIntegrationCheckpoint?: (phase: string, path: string) => void
  onPublicationCheckpoint?: (phase: string, path: string) => void
  onCheckpoint?: (
    phase: Checkpoint,
    paths: { stage: string; container: string; target: string },
  ) => Promise<void>
}

function identity(value: NSDictionary<string, NSObject>): ManagedWorkingCopyIdentity {
  return {
    remote: String(value.objectForKey('remote')),
    branch: String(value.objectForKey('branch')),
    nativeId: String(value.objectForKey('nativeId')),
  }
}

export function createManagedWorkingCopyIOS(
  target: { remote: string; root: string; branch: string },
  credential?: string | (() => string | undefined),
  options: Options = {},
) {
  const { remote, root, branch } = target
  if (!isValidWorkingCopyBranch(branch))
    throw new TransportFailure('rejected', 'Invalid vault branch')
  if (!isRemote(remote)) throw new TransportFailure('rejected', 'Invalid vault identity')
  const separator = remote.indexOf('/')
  const owner = remote.slice(0, separator)
  const repository = remote.slice(separator + 1)
  const endpoint = options.endpoint ?? `https://github.com/${remote}.git`
  const username = options.username ?? 'x-access-token'
  const runId = options.runId ?? NSUUID.UUID().UUIDString
  const onCheckpoint = options.onCheckpoint
  const client = checked((error) =>
    HoliNativeGit.alloc().initWithOwnerRepositoryNameEndpointError(
      owner,
      repository,
      endpoint,
      error,
    ),
  )
  const acquisition = HoliManagedAcquisition.alloc().init()
  const records = HoliManagedIdentity.alloc().init()
  const exists = (path: string) => {
    try {
      checked((error) => client.canonicalRootError(path, error))
      return true
    } catch (error) {
      if (error instanceof TransportFailure && error.refusal.code === 'missing') return false
      throw error
    }
  }
  const reopen = (path: string): ManagedWorkingCopyIdentity => {
    const binding = identity(checked((error) => client.managedIdentityError(path, error)))
    const retained = receipts(path)
      .filter((receipt) => {
        const record = receipt.objectForKey('receipt') as NSDictionary<string, NSObject>
        return (
          String(record.objectForKey('nativeId')) !== binding.nativeId &&
          String(record.objectForKey('phase')) !== 'after-publication'
        )
      })
      .map((receipt) => String(receipt.objectForKey('containerPath')))
    return retained.length ? { ...binding, retainedAcquisitions: retained } : binding
  }
  const receipts = (path: string) => {
    const result = checked((error) => acquisition.receiptsAtTargetError(path, error))
    const list = result.objectForKey('receipts') as NSArray<NSDictionary<string, NSObject>>
    const failures = result.objectForKey('refusals') as NSArray<NSObject>
    if (failures.count)
      throw new TransportFailure('recovery-needed', 'An acquisition ownership record is invalid')
    const found: NSDictionary<string, NSObject>[] = []
    for (let i = 0; i < list.count; i++) found.push(list.objectAtIndex(i))
    return found
  }
  const checkpoint = async (phase: Checkpoint, receipt: NSDictionary<string, NSObject>) => {
    if (onCheckpoint)
      await onCheckpoint(phase, {
        stage: String(receipt.objectForKey('stagePath')),
        container: String(receipt.objectForKey('containerPath')),
        target: String(receipt.objectForKey('targetPath')),
      })
  }
  const transport = (
    start: (
      cancellation: HoliGitCancellation,
      completion: (result: NSDictionary<string, NSObject> | null, error: NSError | null) => void,
    ) => void,
    signal?: AcquisitionSignal,
  ) => {
    const cancellation = HoliGitCancellation.alloc().init()
    const cancel = () => cancellation.cancel()
    signal?.addEventListener('abort', cancel)
    if (signal?.aborted) cancel()
    return new Promise<void>((resolve, reject) => {
      try {
        start(cancellation, (result, error) => {
          try {
            checked((ref) => {
              if (error) ref.value = error
              return result
            })
            resolve()
          } catch (failure) {
            reject(failure)
          }
        })
      } catch (error) {
        reject(error)
      }
    }).finally(() => signal?.removeEventListener('abort', cancel))
  }
  const acquireStage = (
    path: string,
    selected: string,
    token: string,
    signal?: AcquisitionSignal,
  ) =>
    transport((cancellation, completion) => {
      client.acquireAtRootBranchUsernamePasswordCancellationCompletion(
        path,
        selected,
        username,
        token,
        cancellation,
        completion,
      )
    }, signal)
  const finishReceipt = (receipt: NSDictionary<string, NSObject>, signal?: AcquisitionSignal) => {
    const cancellation = HoliGitCancellation.alloc().init()
    let checkpointFailure: unknown
    let checkpointFailed = false
    const checkpoint = options.onPublicationCheckpoint
      ? (phase: string, path: string) => {
          try {
            options.onPublicationCheckpoint?.(phase as 'before-rename' | 'after-rename', path)
          } catch (error) {
            if (!checkpointFailed) checkpointFailure = error
            checkpointFailed = true
            if (phase === 'before-rename') cancellation.cancel()
          }
        }
      : null
    const cancel = () => cancellation.cancel()
    signal?.addEventListener('abort', cancel)
    if (signal?.aborted) cancel()
    return new Promise<void>((resolve, reject) => {
      try {
        acquisition.finishReceiptCancellationCheckpointCompletion(
          receipt,
          cancellation,
          checkpoint,
          (result, error) => {
            try {
              if (checkpointFailed) {
                reject(checkpointFailure)
                return
              }
              checked((ref) => {
                if (error) ref.value = error
                return result
              })
              resolve()
            } catch (failure) {
              reject(failure)
            }
          },
        )
      } catch (error) {
        reject(error)
      }
    }).finally(() => signal?.removeEventListener('abort', cancel))
  }
  const native: ManagedWorkingCopyNative = {
    ...nativeWorkingCopy,
    async canonicalRoot(path) {
      return String(checked((error) => acquisition.rootKeyAtTargetError(path, error)))
    },
    async recover(path, expected) {
      if (!exists(path)) {
        if (expected.nativeId) throw new TransportFailure('stale', 'Managed checkout disappeared')
        return
      }
      const binding = identity(checked((error) => records.readIdentityAtRootError(path, error)))
      if (
        binding.remote !== expected.remote ||
        binding.branch !== expected.branch ||
        (expected.nativeId !== undefined && binding.nativeId !== expected.nativeId)
      )
        throw new TransportFailure('stale', 'Managed checkout identity changed')
      recoverGit(path, options.onNativeIntegrationCheckpoint)
      await recoverMoves(nativeFiles, path, validateStoragePath)
      for (const receipt of receipts(path)) {
        const record = receipt.objectForKey('receipt') as NSDictionary<string, NSObject>
        if (
          String(record.objectForKey('nativeId')) === binding.nativeId &&
          String(record.objectForKey('phase')) !== 'after-publication'
        )
          checked((error) => acquisition.finishReceiptError(receipt, error))
      }
    },
    async commit(path, binding, metadata) {
      return createNativeWorkingCopyCommit(
        options.onNativeIntegrationCheckpoint,
        client,
      ).commitWorkingCopy(
        path,
        binding.remote,
        binding.branch,
        mobileGitPathPolicy,
        metadata,
        binding.nativeId,
      )
    },
    async identity(path) {
      const binding = reopen(path)
      return { remotes: [binding.remote], branch: binding.branch, attached: true }
    },
    async prepare(path, requestedRemote, selected, token, signal?: AcquisitionSignal) {
      if (!token) throw new TransportFailure('rejected', 'GitHub credential is required')
      if (requestedRemote !== remote)
        throw new TransportFailure('rejected', 'Acquisition remote mismatch')
      const previous = receipts(path)
      for (const receipt of previous) {
        const record = receipt.objectForKey('receipt') as NSDictionary<string, NSObject>
        if (String(record.objectForKey('remote')) !== remote)
          throw new TransportFailure(
            'recovery-needed',
            'Interrupted acquisition belongs to another remote',
          )
      }
      if (exists(path)) {
        const binding = reopen(path)
        for (const receipt of previous) {
          const record = receipt.objectForKey('receipt') as NSDictionary<string, NSObject>
          if (String(record.objectForKey('nativeId')) === binding.nativeId)
            checked((error) => acquisition.finishReceiptError(receipt, error))
        }
        return binding
      }
      let receipt = previous.find((item) => {
        const record = item.objectForKey('receipt') as NSDictionary<string, NSObject>
        if (
          String(record.objectForKey('remote')) !== remote ||
          String(record.objectForKey('branch')) !== selected
        )
          return false
        const stage = String(item.objectForKey('stagePath'))
        try {
          const binding = reopen(stage)
          return binding.remote === remote && binding.branch === selected
        } catch (error) {
          if (error instanceof TransportFailure) return false
          throw error
        }
      })
      if (!receipt) {
        receipt = checked((error) =>
          acquisition.beginAtTargetRemoteBranchRunIdError(path, remote, selected, runId, error),
        )
        await checkpoint('prepared', receipt)
        await acquireStage(String(receipt.objectForKey('stagePath')), selected, token, signal)
      }
      const stage = String(receipt.objectForKey('stagePath'))
      await checkpoint('fetched', receipt)
      const incoming = checked((error) => client.committedEntriesHistoryError(stage, false, error))
      authorizeCommittedTree(incoming)
      if (!checked((error) => client.materializeManagedPlanError(stage, incoming, error)))
        throw new TransportFailure('rejected', 'Checkout materialization refused')
      await checkpoint('authorized', receipt)
      if (onCheckpoint) {
        if (
          !checked((error) =>
            acquisition.checkpointReceiptNameError(receipt, 'before-publication', error),
          )
        )
          throw new TransportFailure('rejected', 'Acquisition checkpoint refused')
        await checkpoint('before-publication', receipt)
      }
      await finishReceipt(receipt, signal)
      await checkpoint('after-publication', receipt)
      return reopen(path)
    },
    async binding(path) {
      return identity(checked((error) => records.readIdentityAtRootError(path, error)))
    },
    async reopen(path) {
      return reopen(path)
    },
    async fetch(path, binding, token, signal) {
      if (!token) throw new TransportFailure('rejected', 'GitHub credential is required')
      if (binding.remote !== remote) throw new TransportFailure('rejected', 'Fetch remote mismatch')
      const expected = NSDictionary.dictionaryWithObjectsForKeys(
        [binding.remote, binding.branch, binding.nativeId],
        ['remote', 'branch', 'nativeId'],
      )
      await transport((cancellation, completion) => {
        client.fetchManagedIdentityUsernamePasswordCancellationCompletion(
          path,
          expected,
          username,
          token,
          cancellation,
          completion,
        )
      }, signal)
    },
    async integrate(path, binding, metadata) {
      integrateNativeWorkingCopy(
        client,
        path,
        binding,
        options.onNativeIntegrationCheckpoint,
        metadata,
      )
    },
    async acknowledgeMerge(path, binding, mergeId, resultEntries) {
      return acknowledgeNativeWorkingCopyMerge(
        client,
        path,
        binding,
        mergeId,
        resultEntries,
        options.onNativeIntegrationCheckpoint,
      )
    },
    async completeMerge(path, binding, mergeId, acknowledgmentId, metadata) {
      return completeNativeWorkingCopyMerge(
        client,
        path,
        binding,
        mergeId,
        acknowledgmentId,
        metadata,
        options.onNativeIntegrationCheckpoint,
      )
    },
    async inspectMerge(path) {
      return inspectNativeWorkingCopyMerge(client, path)
    },
    async readMergeSide(path, binding, mergeId, pathName, side) {
      return readNativeWorkingCopyMergeSide(client, path, binding, mergeId, pathName, side)
    },
    async captureMergeResult(path, binding, mergeId) {
      return captureNativeWorkingCopyMergeResult(client, path, binding, mergeId)
    },
    async abortMerge(path, binding, mergeId) {
      abortNativeWorkingCopyMerge(
        client,
        path,
        binding,
        mergeId,
        options.onNativeIntegrationCheckpoint,
      )
    },
    async publish(path, binding, token, signal) {
      if (!token) throw new TransportFailure('rejected', 'GitHub credential is required')
      if (binding.remote !== remote)
        throw new TransportFailure('rejected', 'Publication remote mismatch')
      const plan = checked((error) => client.committedEntriesHistoryError(path, true, error))
      authorizeCommittedTree(plan)
      for (const key of ['remote', 'branch', 'nativeId'] as const)
        if (String(plan.objectForKey(key)) !== binding[key])
          throw new TransportFailure('stale', 'Publication plan identity changed')
      try {
        await transport((cancellation, completion) => {
          client.publishManagedPlanUsernamePasswordCancellationCompletion(
            path,
            plan,
            username,
            token,
            cancellation,
            completion,
          )
        }, signal)
      } catch (error) {
        const refusal =
          typeof error === 'object' && error !== null && 'refusal' in error
            ? (error as { refusal?: { message?: string } }).refusal
            : undefined
        if (/write access to .* not granted|permission to .* denied/i.test(refusal?.message ?? ''))
          throw Object.assign(new Error(refusal?.message), {
            refusal: { ...refusal, code: 'permission' },
          })
        throw error
      }
    },
  }
  return {
    ...createManagedWorkingCopy(native, { remote, root, branch }, credential),
    ...createWorkingCopy(native, { remote, root, branch }),
  }
}

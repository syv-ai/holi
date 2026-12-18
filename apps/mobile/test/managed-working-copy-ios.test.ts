import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@nativescript/core', () => ({ knownFolders: {} }))
vi.mock('../app/native-files.ios', async () => {
  const { createNodeFiles } = await import('./native-files-node')
  return { nativeFiles: createNodeFiles() }
})

import { createManagedWorkingCopyIOS } from '../app/managed-working-copy.ios'
import { nativeWorkingCopy } from '../app/native-working-copy.ios'
import { createWorkingCopy } from '../app/working-copy'
import { createCancellation } from '../app/device-auth'
import { mobileGitPathPolicy } from '@holi/shared/mobile-path-safety'

class NativeArray {
  constructor(readonly values: unknown[] = []) {}
  get count() {
    return this.values.length
  }
  objectAtIndex(index: number) {
    return this.values[index]
  }
  addObject(value: unknown) {
    this.values.push(value)
  }
  static alloc() {
    return new NativeArray()
  }
  init() {
    return this
  }
}
class NativeDictionary {
  static dictionaryWithObjectsForKeys(values: unknown[], keys: string[]) {
    return new NativeDictionary(Object.fromEntries(keys.map((key, index) => [key, values[index]])))
  }
  constructor(readonly values: Record<string, unknown>) {}
  get count() {
    return Object.keys(this.values).length
  }
  get allKeys() {
    return new NativeArray(Object.keys(this.values))
  }
  objectForKey(key: string) {
    return this.values[key]
  }
}
class NativeNumber {
  constructor(readonly intValue: number) {}
  get boolValue() {
    return Boolean(this.intValue)
  }
}
class ErrorReference {
  value: NativeError | undefined
}
type NativeError = {
  code: number
  domain: string
  localizedDescription: string
  userInfo: NativeDictionary
}
type Authorize = (plan: NativeDictionary) => NativeArray | null
type Checkpoint = ((phase: string, path: string) => void) | null
const dict = (values: Record<string, unknown>) => new NativeDictionary(values)
const nativeError = (message: string, recovery = false): NativeError => ({
  code: recovery ? 16 : 22,
  domain: recovery ? 'HoliGitIntegration' : 'HoliManagedIdentity',
  localizedDescription: message,
  userInfo: dict(
    recovery
      ? {
          recoveryNeeded: new NativeNumber(1),
          transactionPath: '.git/holi-integrations/retained',
          NSUnderlyingError: nativeError('Ownership changed'),
        }
      : {},
  ),
})
const identity = () => ({ remote: 'holi/vault', branch: 'main', nativeId: 'checkout-1' })
const tree = (paths: string[]) =>
  dict(
    Object.fromEntries(
      paths.map((path) => [path, dict({ mode: new NativeNumber(0o100644), oid: 'a'.repeat(40) })]),
    ),
  )
const plan = (oldPaths = ['note.md'], newPaths = ['note.md']) =>
  dict({
    oldEntries: tree(oldPaths),
    newEntries: tree(newPaths),
    requiredPaths: new NativeArray([...new Set([...oldPaths, ...newPaths])]),
  })

let base: string
let finishTransport: (() => void) | undefined
let holdTransport = false
let transportCancelled = false
let transportFailure: NativeError | undefined
let finishPublication: (() => void) | undefined
let binding: ReturnType<typeof identity>
let incoming: NativeDictionary
let pending: NativeDictionary | undefined
let outcome: 'noop' | 'already-contained' | 'fast-forward' | 'merged'
let recoveryFailure: boolean
let probeFailure: boolean
let nativeCommitBranch: string | number
let nativeCommitIdentity: string | null
let commitPending: boolean
let retainCommitOnRecovery: boolean
let published: string[]
let nonFastForwardOnce: boolean
let integratedMetadata: string | null | undefined

const mergeId = '00000000-0000-4000-8000-000000000001'
const acknowledgment = {
  acknowledgmentId: '00000000-0000-4000-8000-000000000002',
  mergeId,
  resultTreeOID: 'e'.repeat(40),
}
let nativeAcknowledgment: Record<string, unknown> | undefined

const retainedMerge = {
  id: mergeId,
  headOID: 'a'.repeat(40),
  incomingOID: 'b'.repeat(40),
  baseOID: 'c'.repeat(40),
}
const completion = {
  outcome: 'completed',
  treeOID: acknowledgment.resultTreeOID,
  branch: 'main',
  commitOID: 'd'.repeat(40),
  parentOIDs: new NativeArray([retainedMerge.headOID, retainedMerge.incomingOID]),
}
const completionMetadata = {
  message: 'Chosen resolution',
  author: { name: 'Author', email: 'author@example.invalid' },
}
let nativeCompletion: Record<string, unknown> | undefined
let hasRetainedMerge: boolean

function authorized(metadata: NativeDictionary, authorize: Authorize): boolean {
  const paths = authorize(metadata)
  const required = metadata.objectForKey('requiredPaths') as NativeArray
  return (
    paths instanceof NativeArray &&
    new Set(paths.values).size === paths.count &&
    paths.count === required.count &&
    required.values.every((path) => paths.values.includes(path))
  )
}

beforeEach(async () => {
  finishTransport = undefined
  holdTransport = false
  transportCancelled = false
  transportFailure = undefined
  finishPublication = undefined
  base = await mkdtemp('/tmp/holi-managed-ios-')
  await writeFile(join(base, 'note.md'), 'before')
  binding = identity()
  incoming = plan()
  pending = undefined
  outcome = 'fast-forward'
  recoveryFailure = false
  probeFailure = false
  nativeCommitBranch = 'main'
  nativeCommitIdentity = null
  commitPending = false
  retainCommitOnRecovery = false
  published = []
  nonFastForwardOnce = false
  integratedMetadata = undefined
  nativeAcknowledgment = acknowledgment
  nativeCompletion = completion
  hasRetainedMerge = true
  vi.stubGlobal('NSDictionary', NativeDictionary)
  vi.stubGlobal('NSArray', NativeArray)
  vi.stubGlobal('NSMutableArray', NativeArray)
  vi.stubGlobal('NSNumber', NativeNumber)
  vi.stubGlobal('HoliGitCancellation', {
    alloc: () => {
      let cancelled = false
      return {
        init() {
          return this
        },
        cancel() {
          cancelled = true
        },
        isCancelled() {
          return cancelled
        },
      }
    },
  })
  vi.stubGlobal('NSNull', { null: () => null })
  vi.stubGlobal('NSString', class {})
  vi.stubGlobal('NSUnderlyingErrorKey', 'NSUnderlyingError')
  vi.stubGlobal('NSUUID', { UUID: () => ({ UUIDString: 'test-run' }) })
  vi.stubGlobal('interop', { Reference: ErrorReference })
  const client = {
    init() {
      return this
    },
    initWithOwnerRepositoryNameEndpointError() {
      return this
    },
    canonicalRootError(root: string, error: ErrorReference) {
      if (!existsSync(root)) {
        error.value = { ...nativeError('Missing'), code: 2 }
        return null
      }
      return root
    },
    managedIdentityError(root: string, error: ErrorReference) {
      if (!existsSync(root)) {
        error.value = { ...nativeError('Missing'), code: 2 }
        return null
      }
      return dict(binding)
    },
    materializeManagedPlanError(root: string) {
      writeFileSync(join(root, 'note.md'), 'published')
      return true
    },
    integrationRecoveryPendingError(_root: string, error: ErrorReference) {
      if (probeFailure) error.value = nativeError('Unsafe integration namespace')
      return probeFailure ? false : Boolean(pending)
    },
    commitRecoveryPendingError() {
      return commitPending
    },
    recoverCommitPolicyCheckpointError(
      root: string,
      _policy: (path: string) => number,
      checkpoint: Checkpoint,
      error: ErrorReference,
    ) {
      if (!commitPending) return true
      if (recoveryFailure) {
        error.value = nativeError('Commit recovery requires inspection', true)
        return false
      }
      if (!retainCommitOnRecovery) {
        checkpoint?.('commit-recovery', '')
        writeFileSync(join(root, 'note.md'), 'commit recovered')
        commitPending = false
      }
      return true
    },
    commitWorkingCopyRemoteBranchPolicyMetadataExpectedNativeIdCheckpointError(
      _root: string,
      _remote: string,
      _branch: string,
      _policy: (path: string) => number,
      _metadata: string,
      expectedNativeId: string | null,
      checkpoint: Checkpoint,
    ) {
      nativeCommitIdentity = expectedNativeId
      checkpoint?.('commit-prepared', '')
      return dict({
        outcome: 'committed',
        treeOID: 'a'.repeat(40),
        parentOID: 'b'.repeat(40),
        branch: nativeCommitBranch,
        commitOID: 'c'.repeat(40),
      })
    },
    recoverIntegrationAuthorizeCheckpointError(
      root: string,
      authorize: Authorize,
      checkpoint: Checkpoint,
      error: ErrorReference,
    ) {
      if (commitPending) {
        error.value = nativeError('A commit must recover before integration', true)
        return false
      }
      if (!pending) return true
      if (!authorized(pending, authorize) || recoveryFailure) {
        error.value = nativeError('Recovery requires inspection', true)
        return false
      }
      checkpoint?.('recovery-write', 'note.md')
      writeFileSync(join(root, 'note.md'), 'recovered')
      pending = undefined
      return true
    },
    fetchManagedIdentityUsernamePasswordCancellationCompletion(
      _root: string,
      expected: NativeDictionary,
      _username: string,
      _password: string,
      cancellation: { isCancelled(): boolean },
      completion: (result: NativeDictionary | null, error: NativeError | null) => void,
    ) {
      const finish = () => {
        transportCancelled = cancellation.isCancelled()
        const changed = Object.entries(binding).some(
          ([key, value]) => expected.objectForKey(key) !== value,
        )
        const error = transportFailure ?? (changed ? nativeError('Identity changed') : undefined)
        completion(error ? null : dict({ success: true }), error ?? null)
      }
      if (holdTransport) finishTransport = finish
      else queueMicrotask(finish)
    },
    acquireAtRootBranchUsernamePasswordCancellationCompletion(
      root: string,
      _branch: string,
      _username: string,
      _password: string,
      _cancellation: unknown,
      completion: (result: NativeDictionary | null, error: NativeError | null) => void,
    ) {
      mkdirSync(root, { recursive: true })
      queueMicrotask(() => completion(dict({ success: true }), null))
    },
    integrateManagedIdentityMetadataAuthorizeCheckpointError(
      root: string,
      expectedJSON: string,
      metadata: string | null,
      authorize: Authorize,
      checkpoint: Checkpoint,
      error: ErrorReference,
    ) {
      const expected = JSON.parse(expectedJSON) as Record<string, unknown>
      if (
        Object.keys(expected).length !== 3 ||
        Object.entries(binding).some(([key, value]) => expected[key] !== value) ||
        pending
      ) {
        error.value = nativeError('Managed identity or recovery state changed')
        return null
      }
      if (!authorized(incoming, authorize)) {
        error.value = nativeError('Integration authorization denied')
        return null
      }
      integratedMetadata = metadata
      if (outcome === 'fast-forward') {
        checkpoint?.('integration-write', 'note.md')
        writeFileSync(join(root, 'note.md'), 'integrated')
      }
      return dict({ outcome })
    },
    acknowledgeRetainedMergeIdentityMergeIdResultEntriesPolicyAuthorizeCheckpointError(
      _root: string,
      expectedJSON: string,
      requested: string,
      resultJSON: string,
      policy: (path: string) => number,
      authorize: Authorize,
      _checkpoint: Checkpoint,
      error: ErrorReference,
    ) {
      const expected = JSON.parse(expectedJSON) as Record<string, unknown>
      const entries = JSON.parse(resultJSON) as Record<string, { oid: string; mode: number }>
      const names = Object.keys(entries)
      const result = dict({
        oldEntries: tree([]),
        newEntries: dict(Object.fromEntries(names.map((path) => [path, dict(entries[path])]))),
        requiredPaths: new NativeArray(names),
      })
      if (
        Object.entries(binding).some(([key, value]) => expected[key] !== value) ||
        requested !== mergeId ||
        !names.every((path) => policy(path) === 1) ||
        !authorized(incoming, authorize) ||
        !authorized(result, authorize) ||
        !nativeAcknowledgment
      ) {
        error.value = nativeError('Merge acknowledgment refused')
        return null
      }
      return dict(nativeAcknowledgment)
    },
    retainedMergeStatusError() {
      return dict({ merge: hasRetainedMerge ? dict(retainedMerge) : null })
    },
    completeRetainedMergeIdentityMergeIdAcknowledgmentIdMetadataPolicyAuthorizeCheckpointError(
      _root: string,
      expectedJSON: string,
      requested: string,
      acknowledgmentId: string,
      metadataJSON: string,
      policy: (path: string) => number,
      authorize: Authorize,
      _checkpoint: Checkpoint,
      error: ErrorReference,
    ) {
      const expected = JSON.parse(expectedJSON) as Record<string, unknown>
      const metadata = JSON.parse(metadataJSON) as typeof completionMetadata
      if (
        !hasRetainedMerge ||
        pending ||
        !nativeCompletion ||
        Object.entries(binding).some(([key, value]) => expected[key] !== value) ||
        requested !== retainedMerge.id ||
        acknowledgmentId !== acknowledgment.acknowledgmentId ||
        !metadata.message ||
        !metadata.author?.name ||
        !metadata.author.email ||
        policy('note.md') !== 1 ||
        policy('.env') === 1 ||
        !authorized(incoming, authorize) ||
        !authorized(plan([], ['note.md']), authorize)
      ) {
        error.value = nativeError('Merge completion refused')
        return null
      }
      hasRetainedMerge = false
      return dict(nativeCompletion)
    },
    committedEntriesHistoryError() {
      const entries = incoming.objectForKey('newEntries') as NativeDictionary
      return dict({
        ...binding,
        entries: new NativeArray(
          Object.keys(entries.values).map((path) => dict({ path, kind: 'file' })),
        ),
      })
    },
    publishManagedPlanUsernamePasswordCancellationCompletion(
      root: string,
      _plan: unknown,
      _username: string,
      _token: string,
      cancellation: { isCancelled(): boolean },
      completion: (result: NativeDictionary | null, error: NativeError | null) => void,
    ) {
      const finish = () => {
        transportCancelled = cancellation.isCancelled()
        published.push(readFileSync(join(root, 'note.md'), 'utf8'))
        if (nonFastForwardOnce) {
          nonFastForwardOnce = false
          completion(null, { ...nativeError('Remote advanced'), code: -11 })
          return
        }
        completion(transportFailure ? null : dict({ success: true }), transportFailure ?? null)
      }
      if (holdTransport) finishTransport = finish
      else queueMicrotask(finish)
    },
  }
  vi.stubGlobal('HoliNativeGit', { alloc: () => client })
  vi.stubGlobal('HoliManagedIdentity', {
    alloc: () => ({ init: () => ({ readIdentityAtRootError: () => dict(binding) }) }),
  })
  vi.stubGlobal('HoliManagedAcquisition', {
    alloc: () => ({
      init: () => ({
        rootKeyAtTargetError: (root: string) => root,
        receiptsAtTargetError: () =>
          dict({ receipts: new NativeArray(), refusals: new NativeArray() }),
        beginAtTargetRemoteBranchRunIdError: (root: string) =>
          dict({
            stagePath: join(base, '.stage'),
            containerPath: join(base, '.container'),
            targetPath: root,
            receipt: dict({
              remote: 'holi/vault',
              branch: 'main',
              nativeId: 'checkout-1',
              phase: 'prepared',
            }),
          }),
        checkpointReceiptNameError: () => true,
        finishReceiptCancellationCheckpointCompletion: (
          receipt: NativeDictionary,
          token: { isCancelled(): boolean },
          checkpoint: ((phase: string, path: string) => void) | null,
          completion: (result: NativeDictionary | null, error: NativeError | null) => void,
        ) => {
          queueMicrotask(() => {
            try {
              const target = String(receipt.objectForKey('targetPath'))
              checkpoint?.('before-rename', target)
              if (token.isCancelled()) {
                const error = {
                  ...nativeError('Acquisition cancelled'),
                  userInfo: dict({ HoliGitCancelled: true }),
                }
                finishPublication = () => completion(null, error)
                return
              }
              renameSync(String(receipt.objectForKey('stagePath')), target)
              checkpoint?.('after-rename', target)
              finishPublication = () => completion(dict({ success: true }), null)
            } catch (error) {
              completion(null, nativeError(String(error)))
            }
          })
        },
        finishReceiptError: () => dict({ success: true }),
      }),
    }),
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(base, { recursive: true, force: true })
})
const copy = (
  checkpoint?: (phase: string, path: string) => void,
  onPublicationCheckpoint?: (phase: 'before-rename' | 'after-rename', path: string) => void,
  root = base,
) =>
  createManagedWorkingCopyIOS({ ...identity(), root }, 'token', {
    onNativeIntegrationCheckpoint: checkpoint,
    onPublicationCheckpoint,
  })

it.each([
  ['before-rename', new Error('checkpoint failed')],
  ['after-rename', undefined],
] as const)(
  'reports a publication checkpoint throw at %s only after native completion',
  async (phase, failure) => {
    const target = join(base, 'acquired')
    let reached!: () => void
    const checkpoint = new Promise<void>((resolve) => {
      reached = resolve
    })
    const workingCopy = copy(
      undefined,
      (at) => {
        if (at === phase) {
          reached()
          throw failure
        }
      },
      target,
    )
    const operation = workingCopy.acquire()
    let settled = false
    void operation.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await checkpoint
    let reopened = false
    const queued = workingCopy.reopen().then(
      () => {
        reopened = true
      },
      () => {
        reopened = true
      },
    )
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(reopened).toBe(false)
    finishPublication!()
    await expect(operation).rejects.toBe(failure)
    await queued
    expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
    if (phase === 'after-rename')
      expect(await readFile(join(target, 'note.md'), 'utf8')).toBe('published')
    else {
      expect(existsSync(target)).toBe(false)
      expect(await readFile(join(base, '.stage/note.md'), 'utf8')).toBe('published')
    }
  },
)

it('integrates fetched content through a fresh credential-free native handle', async () => {
  const offline = createManagedWorkingCopyIOS({ ...identity(), root: base })
  await offline.integrateFetched()
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('integrated')
})

it('preserves files and native recovery evidence when offline integration refuses', async () => {
  pending = plan()
  recoveryFailure = true
  const offline = createManagedWorkingCopyIOS({ ...identity(), root: base })
  await expect(offline.integrateFetched()).rejects.toMatchObject({
    refusal: { code: 'recovery-needed', recoveryNeeded: true },
  })
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
})

it.each(['noop', 'already-contained', 'fast-forward', 'merged'] as const)(
  'accepts the native %s receipt through fetch-and-integrate',
  async (selected) => {
    outcome = selected
    const checkpoints: string[] = []
    await expect(
      copy((phase, path) => {
        checkpoints.push(`${phase}:${path}`)
      }).fetchAndIntegrate(),
    ).resolves.toBeUndefined()
    expect(await readFile(join(base, 'note.md'), 'utf8')).toBe(
      selected === 'fast-forward' ? 'integrated' : 'before',
    )
    expect(checkpoints).toEqual(selected === 'fast-forward' ? ['integration-write:note.md'] : [])
  },
)

it.each([
  { oldPaths: ['.ENV'], newPaths: ['note.md'] },
  { oldPaths: ['note.md'], newPaths: ['private.LOCAL.md'] },
  { oldPaths: ['note.md'], newPaths: ['Folder/a.md', 'folder/b.md'] },
])(
  'refuses unsafe old/new metadata without applying integration',
  async ({ oldPaths, newPaths }) => {
    incoming = plan(oldPaths, newPaths)
    await expect(copy().fetchAndIntegrate()).rejects.toMatchObject({
      refusal: { code: 'protected-content' },
      cause: expect.any(Error),
    })
    expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
  },
)

it('decodes Foundation non-fast-forward errors and retries managed publication with captured metadata', async () => {
  hasRetainedMerge = false
  nonFastForwardOnce = true
  const metadata = {
    message: 'Publish recovery',
    author: { name: 'Author', email: 'author@example.invalid' },
  }
  const publishing = copy().publish(metadata)
  metadata.message = 'Changed'
  metadata.author.name = 'Changed'
  await expect(publishing).resolves.toBeUndefined()
  expect(JSON.parse(integratedMetadata ?? 'null')).toEqual({
    message: 'Publish recovery',
    author: { name: 'Author', email: 'author@example.invalid' },
  })
  expect(published).toEqual(['before', 'integrated'])
  expect(hasRetainedMerge).toBe(false)
})

it('authorizes committed publication history with the same protected-path and alias policy', async () => {
  hasRetainedMerge = false
  incoming = plan(['note.md'], ['Notes/a.md', 'notes/b.md'])
  await expect(copy().publish()).rejects.toMatchObject({
    refusal: { code: 'protected-content' },
    cause: expect.any(Error),
  })
  expect(published).toEqual([])
})

it('replays an existing integration offline and delivers the synchronous recovery checkpoint before publication', async () => {
  hasRetainedMerge = false
  pending = plan()
  const checkpoints: string[] = []
  await copy((phase, path) => {
    checkpoints.push(`${phase}:${path}`)
  }).publish()
  expect(published).toEqual(['recovered'])
  expect(checkpoints).toEqual(['recovery-write:note.md'])
})

it('retains recovery-needed and underlying ownership details when replay refuses later publication', async () => {
  hasRetainedMerge = false
  pending = plan()
  recoveryFailure = true
  await expect(copy().publish()).rejects.toMatchObject({
    refusal: {
      code: 'recovery-needed',
      recoveryNeeded: true,
      transactionPath: '.git/holi-integrations/retained',
      nativeError: {
        domain: 'HoliGitIntegration',
        underlying: { domain: 'HoliManagedIdentity', code: 22 },
      },
    },
  })
  expect(published).toEqual([])
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
})

it('preserves both the shared authorization denial and recovery-needed evidence', async () => {
  pending = plan(['note.md'], ['.env'])
  await expect(copy().publish()).rejects.toMatchObject({
    refusal: { code: 'recovery-needed', recoveryNeeded: true },
    cause: expect.any(Error),
  })
  expect(published).toEqual([])
})

it('commits saved content offline through the managed identity and forwards checkpoints', async () => {
  hasRetainedMerge = false
  const metadata = { message: 'Local save', author: { name: 'Author', email: 'a@example.invalid' } }
  const checkpoints: string[] = []
  const checkpointed = createManagedWorkingCopyIOS({ ...identity(), root: base }, undefined, {
    onNativeIntegrationCheckpoint: (phase) => checkpoints.push(phase),
  })
  const operation = checkpointed.commitLocal(metadata)
  metadata.message = 'Changed after call'
  await expect(operation).resolves.toMatchObject({ outcome: 'committed', branch: 'main' })
  expect(checkpoints).toContain('commit-prepared')
  expect(nativeCommitIdentity).toBe('checkout-1')
})

it('does not recover a replacement checkout through a stale handle', async () => {
  const handle = copy()
  await handle.acquire()
  binding = { ...binding, nativeId: 'replacement' }
  pending = plan()
  await expect(handle.commitLocal(completionMetadata)).rejects.toThrow()
  await expect(handle.publish()).rejects.toMatchObject({ refusal: { code: 'stale' } })
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
  expect(published).toEqual([])
})

it('treats a false readonly native probe with NSError as a refusal, not an all-clear', async () => {
  probeFailure = true
  const status = createWorkingCopy(nativeWorkingCopy, { ...identity(), root: base })
  await expect(status.status()).rejects.toMatchObject({
    refusal: { nativeError: { domain: 'HoliManagedIdentity', code: 22 } },
  })
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
})

it('decodes a Foundation commit receipt without coercing a numeric branch', async () => {
  const commit = (branch: string) =>
    nativeWorkingCopy.commitWorkingCopy(base, identity().remote, branch, mobileGitPathPolicy, {
      message: 'Save note',
      author: { name: 'Test', email: 'test@example.invalid' },
    })
  await expect(commit('main')).resolves.toMatchObject({ outcome: 'committed', branch: 'main' })
  nativeCommitBranch = 7
  await expect(commit('7')).rejects.toThrow()
})

it('recovers a pending commit before publishing through the managed interface', async () => {
  hasRetainedMerge = false
  commitPending = true
  await copy().publish()
  expect(published).toEqual(['commit recovered'])
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('commit recovered')
})

it('refuses status while a native commit needs recovery', async () => {
  commitPending = true
  const status = createWorkingCopy(nativeWorkingCopy, { ...identity(), root: base })
  await expect(status.status()).rejects.toThrow()
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
})

it('refuses competing native transactions without changing the checkout', async () => {
  commitPending = true
  pending = plan()
  await expect(copy().publish()).rejects.toThrow()
  expect(published).toEqual([])
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
})

it('preserves native commit recovery refusal evidence', async () => {
  commitPending = true
  recoveryFailure = true
  await expect(copy().publish()).rejects.toMatchObject({
    refusal: { code: 'recovery-needed', recoveryNeeded: true },
  })
  expect(published).toEqual([])
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
})

it('does not publish after recovery reports success but leaves a pending commit', async () => {
  commitPending = true
  retainCommitOnRecovery = true
  await expect(copy().publish()).rejects.toThrow()
  expect(published).toEqual([])
  expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
})

it.each(['baseEntries', 'incomingEntries'])(
  'refuses a protected merge input in %s before applying content',
  async (key) => {
    incoming.values.baseEntries = tree(['note.md'])
    incoming.values.incomingEntries = tree(['note.md'])
    incoming.values[key] = tree(['secret.local.md'])
    incoming.values.requiredPaths = new NativeArray(['note.md', 'secret.local.md'])
    await expect(copy().fetchAndIntegrate()).rejects.toMatchObject({
      refusal: { code: 'protected-content' },
    })
    expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
  },
)

it('accepts a strict native acknowledgment of a directory/file choice, separately authorizing its result', async () => {
  incoming = plan(['shape'], ['shape/child.md'])
  await expect(
    copy().acknowledgeMerge(mergeId, {
      'shape/child.md': { mode: 0o100755, oid: 'a'.repeat(40) },
    }),
  ).resolves.toEqual(acknowledgment)
  await expect(
    copy().acknowledgeMerge(mergeId, {
      shape: { mode: 0o100644, oid: 'a'.repeat(40) },
      'shape/child.md': { mode: 0o100755, oid: 'a'.repeat(40) },
    }),
  ).rejects.toBeInstanceOf(Error)
})

it.each([
  { acknowledgmentId: new NativeNumber(1) },
  { mergeId: acknowledgment.acknowledgmentId },
  { resultTreeOID: `${'e'.repeat(40)}\n` },
  { resultTreeOID: { toString: () => acknowledgment.resultTreeOID } },
  { extra: 'unexpected' },
])('rejects malformed or misbound Foundation acknowledgment %j', async (invalid) => {
  nativeAcknowledgment = { ...acknowledgment, ...invalid }
  await expect(copy().acknowledgeMerge(mergeId, {})).rejects.toMatchObject({
    refusal: { code: 'rejected' },
  })
})

it('decodes an ordered offline completion and clears the active merge', async () => {
  incoming = plan(['shape'], ['shape/child.md'])
  const managed = copy()
  await expect(
    managed.completeMerge(mergeId, acknowledgment.acknowledgmentId, completionMetadata),
  ).resolves.toEqual({
    ...completion,
    parentOIDs: completion.parentOIDs.values,
  })
  await expect(
    managed.completeMerge(mergeId, acknowledgment.acknowledgmentId, completionMetadata),
  ).rejects.toThrow()
})

it.each([
  { treeOID: new NativeNumber(1) },
  { branch: 'other' },
  { outcome: 'committed' },
  { parentOIDs: [retainedMerge.headOID, retainedMerge.incomingOID] },
  { parentOIDs: new NativeArray([retainedMerge.incomingOID, retainedMerge.headOID]) },
  {
    parentOIDs: new NativeArray([
      retainedMerge.headOID,
      retainedMerge.incomingOID,
      retainedMerge.baseOID,
    ]),
  },
  { commitOID: `${completion.commitOID}\n` },
  { extra: 'unexpected' },
])('rejects malformed or misbound Foundation completion %j', async (invalid) => {
  nativeCompletion = { ...completion, ...invalid }
  await expect(
    copy().completeMerge(mergeId, acknowledgment.acknowledgmentId, completionMetadata),
  ).rejects.toMatchObject({
    refusal: { code: 'rejected' },
  })
})

it.each(['fetch', 'publish'] as const)(
  '%s holds same-root access until completion and preserves a confirmed success after abort',
  async (operation) => {
    hasRetainedMerge = false
    holdTransport = true
    const cancellation = createCancellation()
    let detached = false
    const signal = {
      get aborted() {
        return cancellation.signal.aborted
      },
      addEventListener: cancellation.signal.addEventListener,
      removeEventListener: (
        ...args: Parameters<typeof cancellation.signal.removeEventListener>
      ) => {
        detached = true
        cancellation.signal.removeEventListener(...args)
      },
    }
    let settled = false
    const managed = copy()
    const request =
      operation === 'fetch' ? managed.fetch({ signal }) : managed.publish(undefined, { signal })
    const pending = request.then(() => {
      settled = true
    })
    await vi.waitFor(() => expect(finishTransport).toBeTypeOf('function'))
    cancellation.abort()
    let reopened = false
    const waiting = managed.reopen().then(() => {
      reopened = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    expect(reopened).toBe(false)
    expect(detached).toBe(false)
    const other = join(base, 'independent')
    mkdirSync(other)
    await expect(copy(undefined, undefined, other).reopen()).resolves.toMatchObject(identity())
    finishTransport!()
    await pending
    await waiting
    expect(transportCancelled).toBe(true)
    expect(detached).toBe(true)
    expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('before')
  },
)

it.each(['fetch', 'publish'] as const)(
  '%s reports the actual native failure, not the aborted signal',
  async (operation) => {
    hasRetainedMerge = false
    holdTransport = true
    const cancellation = createCancellation()
    const managed = copy()
    const request =
      operation === 'fetch'
        ? managed.fetch({ signal: cancellation.signal })
        : managed.publish(undefined, { signal: cancellation.signal })
    const rejected = expect(request).rejects.toMatchObject({ refusal: { code: 'rejected' } })
    await vi.waitFor(() => expect(finishTransport).toBeTypeOf('function'))
    transportFailure = nativeError('Unrelated failure')
    cancellation.abort()
    finishTransport!()
    await rejected
    transportFailure = undefined
    holdTransport = false
    await expect(managed.fetch()).resolves.toBeUndefined()
  },
)

it('reports cancellation only when native transport took the cancellation path', async () => {
  holdTransport = true
  const cancellation = createCancellation()
  const pending = copy().fetch({ signal: cancellation.signal })
  const rejected = expect(pending).rejects.toMatchObject({ cancelled: true })
  await vi.waitFor(() => expect(finishTransport).toBeTypeOf('function'))
  transportFailure = { ...nativeError('Cancelled'), userInfo: dict({ HoliGitCancelled: true }) }
  cancellation.abort()
  finishTransport!()
  await rejected
})

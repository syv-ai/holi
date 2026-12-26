import { authorizeMobileGitTree, mobileGitPathPolicy } from '@holi/shared/mobile-path-safety'
import {
  parseMergeAcknowledgment,
  type MergeResultEntries,
  type MergeCompletion,
  type ManagedWorkingCopyIdentity,
  type WorkingCopyCommitMetadata,
  type WorkingCopyRefusal,
  type RetainedMergeSide,
} from './working-copy'

export class NativeGitFailure extends Error {
  readonly refusal: WorkingCopyRefusal
  constructor(code: string, message: string, details: Partial<WorkingCopyRefusal> = {}) {
    super(message)
    this.refusal = { ...details, code, message }
  }
}

function nativeErrorDetails(error: NSError): NonNullable<WorkingCopyRefusal['nativeError']> {
  const underlying = error.userInfo?.objectForKey(NSUnderlyingErrorKey) as NSError | undefined
  return {
    code: Number(error.code),
    domain: String(error.domain),
    message: String(error.localizedDescription),
    ...(underlying ? { underlying: nativeErrorDetails(underlying) } : {}),
  }
}

export function checkedNativeGit<T>(operation: (error: interop.Reference<NSError>) => T | null): T {
  const error = new interop.Reference<NSError>()
  const result = operation(error)
  if (error.value) {
    const value = error.value
    const number = Number(value.code)
    const recovery: unknown = value.userInfo?.objectForKey('recoveryNeeded')
    const recoveryNeeded =
      recovery === true || recovery === 1 || (recovery instanceof NSNumber && recovery.boolValue)
    const code =
      number === 13 && value.userInfo?.objectForKey('gitErrorClass') != null
        ? 'permission'
        : recoveryNeeded
          ? 'recovery-needed'
          : number === 2 || number === -3
            ? 'missing'
            : number === -16
              ? 'authentication'
              : number === -17
                ? 'certificate'
                : number === -11
                  ? 'non-fast-forward'
                  : number === -15
                    ? 'stale'
                    : number === -7 || number === 27
                      ? 'resource-limit'
                      : number === 17 || number === -4
                        ? 'collision'
                        : number === 22 || number === 1 || number === -12
                          ? 'rejected'
                          : number === -1
                            ? 'transport'
                            : 'rejected'
    const transaction = value.userInfo?.objectForKey('transactionPath')
    const cancelled = value.userInfo?.objectForKey('HoliGitCancelled')
    if (
      cancelled === true ||
      cancelled === 1 ||
      (cancelled instanceof NSNumber && cancelled.boolValue)
    )
      throw Object.assign(new NativeGitFailure('cancelled', String(value.localizedDescription)), {
        cancelled: true,
      })
    throw new NativeGitFailure(code, String(value.localizedDescription), {
      nativeError: nativeErrorDetails(value),
      ...(recoveryNeeded ? { recoveryNeeded: true } : {}),
      ...(transaction ? { transactionPath: text(transaction) } : {}),
    })
  }
  if (result === null || result === undefined)
    throw new NativeGitFailure('transport', 'Native operation returned no result')
  return result
}

function array(value: unknown): NSArray<NSObject> {
  if (!(value instanceof NSArray)) throw new Error('Invalid native metadata array')
  return value
}

function dictionary(value: unknown): NSDictionary<string, NSObject> {
  if (!(value instanceof NSDictionary)) throw new Error('Invalid native metadata dictionary')
  return value
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof NSString) return String(value)
  throw new Error('Invalid native metadata string')
}

export function authorizeCommittedTree(plan: NSDictionary<string, NSObject>): void {
  try {
    const history = plan.objectForKey('trees')
    const groups = history == null ? null : array(history)
    for (let index = 0; index < (groups?.count ?? 1); index++) {
      const tree = groups ? dictionary(groups.objectAtIndex(index)) : plan
      const entries = array(tree.objectForKey('entries'))
      authorizeMobileGitTree(
        Array.from({ length: entries.count }, (_, entryIndex) => {
          const entry = dictionary(entries.objectAtIndex(entryIndex))
          return { path: text(entry.objectForKey('path')), kind: text(entry.objectForKey('kind')) }
        }),
      )
    }
  } catch (error) {
    throw Object.assign(new NativeGitFailure('protected-content', String(error)), { cause: error })
  }
}

function authorizeIntegration(plan: NSDictionary<string, NSObject>): NSArray<string> {
  const keys = plan.allKeys
  const available = Array.from({ length: keys.count }, (_, index) =>
    text(keys.objectAtIndex(index)),
  )
  const treeKeys = ['oldEntries', 'newEntries', 'baseEntries', 'incomingEntries', 'cleanEntries']
  if (
    !available.includes('oldEntries') ||
    !available.includes('newEntries') ||
    !available.includes('requiredPaths') ||
    available.some(
      (key) =>
        ![
          ...treeKeys,
          'requiredPaths',
          'identity',
          'outcome',
          'headOid',
          'targetOid',
          'incomingOid',
          'baseOid',
          'version',
          'kind',
          'conflicts',
          'stagedIndex',
          'preexistingPaths',
        ].includes(key),
    ) ||
    available.includes('baseEntries') !== available.includes('incomingEntries')
  )
    throw new Error('Invalid native integration authorization plan')
  const trees = treeKeys
    .filter((key) => available.includes(key))
    .map((key) => {
      const entries = dictionary(plan.objectForKey(key))
      const keys = entries.allKeys
      return authorizeMobileGitTree(
        Array.from({ length: keys.count }, (_, index) => {
          const path = text(keys.objectAtIndex(index))
          const entry = dictionary(entries.objectForKey(path))
          const rawMode = entry.objectForKey('mode')
          const mode = rawMode instanceof NSNumber ? rawMode.intValue : rawMode
          return { path, kind: mode === 0o100644 || mode === 0o100755 ? 'file' : 'unsupported' }
        }),
      )
    })
  const required = array(plan.objectForKey('requiredPaths'))
  const paths = Array.from({ length: required.count }, (_, index) =>
    text(required.objectAtIndex(index)),
  )
  const expected = new Set(trees.flat())
  if (
    new Set(paths).size !== paths.length ||
    paths.length !== expected.size ||
    paths.some((path) => !expected.has(path))
  )
    throw new Error('Native integration authorization paths do not match the trees')
  const authorized = NSMutableArray.alloc<string>().init()
  for (const path of paths) authorized.addObject(path)
  return authorized
}

function nativeObject(value: unknown, key?: string): unknown {
  if (value === NSNull.null()) return null
  if (value instanceof NSDictionary) {
    const keys = value.allKeys as NSArray<NSObject>
    return Object.fromEntries(
      Array.from({ length: keys.count }, (_, index) => {
        const key = text(keys.objectAtIndex(index))
        return [key, nativeObject(value.objectForKey(key), key)]
      }),
    )
  }
  if (value instanceof NSArray)
    return Array.from({ length: value.count }, (_, index) =>
      nativeObject(value.objectAtIndex(index)),
    )
  if (value instanceof NSString) return String(value)
  if (value instanceof NSNumber || typeof value === 'number') {
    const number = Number(value)
    if (key === 'acknowledged' || key === 'present') {
      if (number === 0) return false
      if (number === 1) return true
      throw new Error('Invalid native boolean flag')
    }
    return number
  }
  return value
}

function withAuthorization<T>(
  operation: (authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null) => T,
): T {
  let rejection: unknown
  try {
    const result = operation((plan) => {
      try {
        return authorizeIntegration(plan)
      } catch (error) {
        rejection = error
        return null
      }
    })
    if (rejection) throw rejection
    return result
  } catch (error) {
    if (!rejection) throw error
    if (error instanceof NativeGitFailure && error.refusal.recoveryNeeded) {
      error.cause = rejection
      throw error
    }
    throw Object.assign(new NativeGitFailure('protected-content', String(rejection)), {
      cause: rejection,
    })
  }
}

export function inspectNativeWorkingCopyMerge(client: HoliNativeGit, root: string): unknown {
  const status = checkedNativeGit((error) => client.retainedMergeStatusError(root, error))
  const result = nativeObject(status) as Record<string, unknown>
  return result.merge ?? null
}

export function readNativeWorkingCopyMergeSide(
  client: HoliNativeGit,
  root: string,
  identity: ManagedWorkingCopyIdentity,
  mergeId: string,
  path: string,
  side: RetainedMergeSide,
): unknown {
  const expected = JSON.stringify({
    remote: identity.remote,
    branch: identity.branch,
    nativeId: identity.nativeId,
  })
  const result = withAuthorization((authorize) =>
    checkedNativeGit((error) =>
      client.readRetainedMergeSideIdentityMergeIdPathSideAuthorizeError(
        root,
        expected,
        mergeId,
        path,
        side,
        authorize,
        error,
      ),
    ),
  )
  return nativeObject(result)
}

export function captureNativeWorkingCopyMergeResult(
  client: HoliNativeGit,
  root: string,
  identity: ManagedWorkingCopyIdentity,
  mergeId: string,
): unknown {
  const expected = JSON.stringify({
    remote: identity.remote,
    branch: identity.branch,
    nativeId: identity.nativeId,
  })
  const result = withAuthorization((authorize) =>
    checkedNativeGit((error) =>
      client.captureRetainedMergeResultIdentityMergeIdPolicyAuthorizeError(
        root,
        expected,
        mergeId,
        mobileGitPathPolicy,
        authorize,
        error,
      ),
    ),
  )
  return nativeObject(result)
}

export function integrateNativeWorkingCopy(
  client: HoliNativeGit,
  root: string,
  identity: ManagedWorkingCopyIdentity,
  checkpoint?: (phase: string, path: string) => void,
  metadata?: WorkingCopyCommitMetadata,
): void {
  const expected = JSON.stringify({
    remote: identity.remote,
    branch: identity.branch,
    nativeId: identity.nativeId,
  })
  const receipt = withAuthorization((authorize) =>
    checkedNativeGit((error) =>
      client.integrateManagedIdentityMetadataAuthorizeCheckpointError(
        root,
        expected,
        metadata === undefined ? null : JSON.stringify(metadata),
        authorize,
        checkpoint ?? null,
        error,
      ),
    ),
  )
  if (
    !['noop', 'already-contained', 'fast-forward', 'merged', 'retained-conflict'].includes(
      text(receipt.objectForKey('outcome')),
    )
  )
    throw new NativeGitFailure('rejected', 'Invalid native integration receipt')
}

export function recoverNativeIntegration(
  root: string,
  checkpoint?: (phase: string, path: string) => void,
): void {
  const recovered = withAuthorization((authorize) =>
    checkedNativeGit((error) =>
      HoliNativeGit.alloc()
        .init()
        .recoverIntegrationAuthorizeCheckpointError(root, authorize, checkpoint ?? null, error),
    ),
  )
  if (!recovered)
    throw new NativeGitFailure('recovery-needed', 'Native integration recovery refused', {
      recoveryNeeded: true,
    })
}

export function nativeIntegrationRecoveryPending(root: string): boolean {
  return checkedNativeGit((error) =>
    HoliNativeGit.alloc().init().integrationRecoveryPendingError(root, error),
  )
}

export function abortNativeWorkingCopyMerge(
  client: HoliNativeGit,
  root: string,
  identity: ManagedWorkingCopyIdentity,
  mergeId: string,
  checkpoint?: (phase: string, path: string) => void,
): void {
  const expected = JSON.stringify({
    remote: identity.remote,
    branch: identity.branch,
    nativeId: identity.nativeId,
  })
  const result = withAuthorization((authorize) =>
    checkedNativeGit((error) =>
      client.abortRetainedMergeIdentityMergeIdAuthorizeCheckpointError(
        root,
        expected,
        mergeId,
        authorize,
        checkpoint ?? null,
        error,
      ),
    ),
  )
  if (!result) throw new NativeGitFailure('rejected', 'Native merge abort refused')
}

export function acknowledgeNativeWorkingCopyMerge(
  client: HoliNativeGit,
  root: string,
  identity: ManagedWorkingCopyIdentity,
  mergeId: string,
  resultEntries: MergeResultEntries,
  checkpoint?: (phase: string, path: string) => void,
) {
  const expected = JSON.stringify({
    remote: identity.remote,
    branch: identity.branch,
    nativeId: identity.nativeId,
  })
  const result = withAuthorization((authorize) =>
    checkedNativeGit((error) =>
      client.acknowledgeRetainedMergeIdentityMergeIdResultEntriesPolicyAuthorizeCheckpointError(
        root,
        expected,
        mergeId,
        JSON.stringify(resultEntries),
        mobileGitPathPolicy,
        authorize,
        checkpoint ?? null,
        error,
      ),
    ),
  )
  try {
    const receipt = dictionary(result)
    const keys = array(receipt.allKeys)
    const names = ['acknowledgmentId', 'mergeId', 'resultTreeOID']
    if (keys.count !== names.length) throw new Error('Invalid acknowledgment keys')
    const actual = new Set(
      Array.from({ length: keys.count }, (_, i) => text(keys.objectAtIndex(i))),
    )
    if (names.some((name) => !actual.has(name))) throw new Error('Invalid acknowledgment keys')
    return parseMergeAcknowledgment(
      Object.fromEntries(names.map((name) => [name, text(receipt.objectForKey(name))])),
      mergeId,
    )
  } catch (error) {
    throw Object.assign(new NativeGitFailure('rejected', 'Invalid native merge acknowledgment'), {
      cause: error,
    })
  }
}

export function completeNativeWorkingCopyMerge(
  client: HoliNativeGit,
  root: string,
  identity: ManagedWorkingCopyIdentity,
  mergeId: string,
  acknowledgmentId: string,
  metadata: WorkingCopyCommitMetadata,
  checkpoint?: (phase: string, path: string) => void,
): MergeCompletion {
  const expected = JSON.stringify({
    remote: identity.remote,
    branch: identity.branch,
    nativeId: identity.nativeId,
  })
  const result = withAuthorization((authorize) =>
    checkedNativeGit((error) =>
      client.completeRetainedMergeIdentityMergeIdAcknowledgmentIdMetadataPolicyAuthorizeCheckpointError(
        root,
        expected,
        mergeId,
        acknowledgmentId,
        JSON.stringify(metadata),
        mobileGitPathPolicy,
        authorize,
        checkpoint ?? null,
        error,
      ),
    ),
  )
  try {
    const receipt = dictionary(result)
    const keys = array(receipt.allKeys)
    const names = ['outcome', 'treeOID', 'branch', 'commitOID', 'parentOIDs']
    if (keys.count !== names.length) throw new Error('Invalid completion keys')
    const actual = new Set(
      Array.from({ length: keys.count }, (_, i) => text(keys.objectAtIndex(i))),
    )
    if (names.some((name) => !actual.has(name))) throw new Error('Invalid completion keys')
    const parents = array(receipt.objectForKey('parentOIDs'))
    const outcome = text(receipt.objectForKey('outcome'))
    if (parents.count !== 2 || outcome !== 'completed') throw new Error('Invalid completion result')
    return {
      outcome,
      treeOID: text(receipt.objectForKey('treeOID')),
      branch: text(receipt.objectForKey('branch')),
      commitOID: text(receipt.objectForKey('commitOID')),
      parentOIDs: [text(parents.objectAtIndex(0)), text(parents.objectAtIndex(1))],
    }
  } catch (error) {
    throw Object.assign(new NativeGitFailure('rejected', 'Invalid native merge completion'), {
      cause: error,
    })
  }
}

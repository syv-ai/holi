import {
  authorizeMobileGitTree,
  mobileGitPathPolicy,
  isRemote,
  isValidWorkingCopyBranch,
  shownPathOrNull,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared/mobile-path-safety'
import { withVaultLock } from './vault-lock'
import { withVaultOperation } from './operation-gate'
import type { NativeFiles } from './native-files'
import { createCancellation } from './device-auth'

export type AcquisitionSignal = NonNullable<ReturnType<typeof createCancellation>['signal']>
export type AcquisitionOptions = { signal?: AcquisitionSignal }

export class AcquisitionCancelled extends Error {
  readonly cancelled = true
  constructor() {
    super('Vault acquisition cancelled')
  }
}

export function throwIfAcquisitionCancelled(signal?: AcquisitionSignal): void {
  if (signal?.aborted) throw new AcquisitionCancelled()
}

export function isAcquisitionCancelled(error: unknown): boolean {
  return (
    error instanceof AcquisitionCancelled ||
    (typeof error === 'object' &&
      error !== null &&
      'cancelled' in error &&
      error.cancelled === true)
  )
}

export type WorkingCopyChange = {
  path: VaultRelPath
  staged: boolean
  worktree: boolean
  conflict: boolean
}

type WorkingCopyMerge = {
  id: string
  headOID: string
  incomingOID: string
  baseOID: string
}

type RetainedMergeConflict = {
  base: { path: VaultRelPath; oid: string; mode: 0o100644 | 0o100755 } | null
  ours: { path: VaultRelPath; oid: string; mode: 0o100644 | 0o100755 } | null
  theirs: { path: VaultRelPath; oid: string; mode: 0o100644 | 0o100755 } | null
}

export type RetainedMergeInspection = WorkingCopyMerge & {
  remote: string
  branch: string
  nativeId: string
  conflicts: RetainedMergeConflict[]
  oursEntries: MergeResultEntries
  theirsEntries: MergeResultEntries
  cleanEntries: MergeResultEntries
  acknowledged: boolean
  acknowledgmentId: string | null
  acknowledgedEntries: MergeResultEntries | null
}

export type RetainedMergeSide = 'base' | 'ours' | 'theirs'
export type RetainedMergeSideRead =
  | { present: false; bytes: null; mode: null; oid: null }
  | { present: true; bytes: Uint8Array; mode: 0o100644 | 0o100755; oid: string }

export type MergeResultEntries = Readonly<
  Record<string, { oid: string; mode: 0o100644 | 0o100755 }>
>

export type MergeAcknowledgment = {
  acknowledgmentId: string
  mergeId: string
  resultTreeOID: string
}

export type MergeCompletion = {
  outcome: 'completed'
  treeOID: string
  branch: string
  commitOID: string
  parentOIDs: [string, string]
}

const mergeUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const mergeOID = /^[0-9a-f]{40}$/

function exactMatch(value: unknown, pattern: RegExp, length: number): value is string {
  return typeof value === 'string' && value.length === length && pattern.test(value)
}

export function parseMergeAcknowledgment(
  value: unknown,
  expectedMergeId: string,
): MergeAcknowledgment {
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.keys(value).length !== 3 ||
    !['acknowledgmentId', 'mergeId', 'resultTreeOID'].every((key) => Object.hasOwn(value, key))
  )
    throw new Error('Invalid native merge acknowledgment')
  const { acknowledgmentId, mergeId, resultTreeOID } = value as Record<string, unknown>
  if (
    !exactMatch(acknowledgmentId, mergeUUID, 36) ||
    mergeId !== expectedMergeId ||
    !exactMatch(resultTreeOID, mergeOID, 40)
  )
    throw new Error('Invalid native merge acknowledgment')
  return { acknowledgmentId, mergeId: expectedMergeId, resultTreeOID }
}

function parseMergeCompletion(
  value: unknown,
  branch: string,
  merge: WorkingCopyMerge,
): MergeCompletion {
  const invalid = () => new Error('Invalid native merge completion')
  const keys = ['outcome', 'treeOID', 'branch', 'commitOID', 'parentOIDs']
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    throw invalid()
  const receipt = value as Record<string, unknown>
  const { outcome, treeOID, commitOID, parentOIDs } = receipt
  if (
    outcome !== 'completed' ||
    receipt.branch !== branch ||
    !exactMatch(treeOID, mergeOID, 40) ||
    !exactMatch(commitOID, mergeOID, 40) ||
    !Array.isArray(parentOIDs) ||
    parentOIDs.length !== 2 ||
    !exactMatch(parentOIDs[0], mergeOID, 40) ||
    !exactMatch(parentOIDs[1], mergeOID, 40) ||
    parentOIDs[0] !== merge.headOID ||
    parentOIDs[1] !== merge.incomingOID ||
    parentOIDs[0] === parentOIDs[1] ||
    parentOIDs.includes(commitOID)
  )
    throw invalid()
  return { outcome, treeOID, branch, commitOID, parentOIDs: [parentOIDs[0], parentOIDs[1]] }
}

function captureMergeResult(entries: MergeResultEntries): MergeResultEntries {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries))
    throw new Error('Invalid merge result inventory')
  const captured = Object.entries(entries).map(([path, entry]) => {
    const { oid, mode } = entry ?? {}
    if (
      !entry ||
      typeof entry !== 'object' ||
      Object.keys(entry).length !== 2 ||
      !Object.hasOwn(entry, 'oid') ||
      !Object.hasOwn(entry, 'mode') ||
      !exactMatch(oid, mergeOID, 40) ||
      (mode !== 0o100644 && mode !== 0o100755)
    )
      throw new Error('Invalid merge result entry')
    return [path, Object.freeze({ oid, mode })] as const
  })
  authorizeMobileGitTree(captured.map(([path]) => ({ path, kind: 'file' })))
  return Object.freeze(Object.fromEntries(captured))
}

function decodeBase64(value: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const bytes = new Uint8Array((value.length / 4) * 3 - padding)
  let output = 0
  for (let index = 0; index < value.length; index += 4) {
    const a = alphabet.indexOf(value.charAt(index))
    const b = alphabet.indexOf(value.charAt(index + 1))
    const c = value.charAt(index + 2) === '=' ? 0 : alphabet.indexOf(value.charAt(index + 2))
    const d = value.charAt(index + 3) === '=' ? 0 : alphabet.indexOf(value.charAt(index + 3))
    const bits = (a << 18) | (b << 12) | (c << 6) | d
    if (output < bytes.length) bytes[output++] = (bits >>> 16) & 255
    if (output < bytes.length) bytes[output++] = (bits >>> 8) & 255
    if (output < bytes.length) bytes[output++] = bits & 255
  }
  return bytes
}

function parseRetainedMergeInspection(
  value: unknown,
  identity: ManagedWorkingCopyIdentity,
  expectedMergeId: string,
): RetainedMergeInspection {
  const invalid = () => new Error('Invalid native retained merge inspection')
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  const record = value as Record<string, unknown>
  const expectedKeys = [
    'id',
    'remote',
    'branch',
    'nativeId',
    'headOID',
    'incomingOID',
    'baseOID',
    'conflicts',
    'oursEntries',
    'theirsEntries',
    'cleanEntries',
    'acknowledged',
    'acknowledgmentId',
    'acknowledgedEntries',
  ]
  if (
    Object.keys(record).length !== expectedKeys.length ||
    !expectedKeys.every((key) => Object.hasOwn(record, key)) ||
    record.id !== expectedMergeId ||
    record.remote !== identity.remote ||
    record.branch !== identity.branch ||
    record.nativeId !== identity.nativeId ||
    !exactMatch(record.headOID, mergeOID, 40) ||
    !exactMatch(record.incomingOID, mergeOID, 40) ||
    !exactMatch(record.baseOID, mergeOID, 40) ||
    !Array.isArray(record.conflicts) ||
    record.conflicts.length === 0 ||
    !record.oursEntries ||
    typeof record.oursEntries !== 'object' ||
    Array.isArray(record.oursEntries) ||
    !record.theirsEntries ||
    typeof record.theirsEntries !== 'object' ||
    Array.isArray(record.theirsEntries) ||
    !record.cleanEntries ||
    typeof record.cleanEntries !== 'object' ||
    Array.isArray(record.cleanEntries) ||
    typeof record.acknowledged !== 'boolean' ||
    !(record.acknowledgmentId === null || exactMatch(record.acknowledgmentId, mergeUUID, 36)) ||
    !(
      record.acknowledgedEntries === null ||
      (typeof record.acknowledgedEntries === 'object' && !Array.isArray(record.acknowledgedEntries))
    ) ||
    record.acknowledged !== (record.acknowledgmentId !== null) ||
    record.acknowledged !== (record.acknowledgedEntries !== null)
  )
    throw invalid()
  const parseEntries = (entries: unknown): MergeResultEntries => {
    const result = entries as Record<string, unknown>
    const parsed = Object.fromEntries(
      Object.entries(result).map(([path, entry]) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid()
        const candidate = entry as Record<string, unknown>
        if (
          Object.keys(candidate).length !== 2 ||
          !Object.hasOwn(candidate, 'oid') ||
          !Object.hasOwn(candidate, 'mode') ||
          !safePath(path) ||
          !exactMatch(candidate.oid, mergeOID, 40) ||
          (candidate.mode !== 0o100644 && candidate.mode !== 0o100755)
        )
          throw invalid()
        return [path, { oid: candidate.oid, mode: candidate.mode }]
      }),
    ) as Record<string, { oid: string; mode: 0o100644 | 0o100755 }>
    authorizeMobileGitTree(Object.keys(parsed).map((path) => ({ path, kind: 'file' })))
    return Object.freeze(parsed)
  }
  const seen = new Set<string>()
  const conflicts = record.conflicts.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid()
    const sides = item as Record<string, unknown>
    if (
      Object.keys(sides).length !== 3 ||
      !['base', 'ours', 'theirs'].every((side) => Object.hasOwn(sides, side)) ||
      !Object.values(sides).some((entry) => entry !== null)
    )
      throw invalid()
    const parsed: RetainedMergeConflict = { base: null, ours: null, theirs: null }
    for (const side of ['base', 'ours', 'theirs'] as const) {
      const entry = sides[side]
      if (entry === null) continue
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid()
      const candidate = entry as Record<string, unknown>
      if (
        Object.keys(candidate).length !== 3 ||
        !Object.hasOwn(candidate, 'path') ||
        !Object.hasOwn(candidate, 'oid') ||
        !Object.hasOwn(candidate, 'mode') ||
        !safePath(candidate.path as string) ||
        !exactMatch(candidate.oid, mergeOID, 40) ||
        (candidate.mode !== 0o100644 && candidate.mode !== 0o100755) ||
        seen.has(`${side}:${candidate.path}`)
      )
        throw invalid()
      seen.add(`${side}:${candidate.path}`)
      parsed[side] = {
        path: candidate.path as VaultRelPath,
        oid: candidate.oid,
        mode: candidate.mode,
      }
    }
    return parsed
  })
  const oursEntries = parseEntries(record.oursEntries)
  const theirsEntries = parseEntries(record.theirsEntries)
  const cleanEntries = parseEntries(record.cleanEntries)
  const acknowledgedEntries =
    record.acknowledgedEntries === null ? null : parseEntries(record.acknowledgedEntries)
  return {
    id: expectedMergeId,
    headOID: record.headOID as string,
    incomingOID: record.incomingOID as string,
    baseOID: record.baseOID as string,
    remote: identity.remote,
    branch: identity.branch,
    nativeId: identity.nativeId,
    conflicts,
    oursEntries,
    theirsEntries,
    cleanEntries,
    acknowledged: record.acknowledged,
    acknowledgmentId: record.acknowledgmentId as string | null,
    acknowledgedEntries,
  }
}

export type WorkingCopyStatus = {
  changes: WorkingCopyChange[]
  merge: WorkingCopyMerge | null
}

export type ManagedWorkingCopyIdentity = {
  remote: string
  branch: string
  nativeId: string
  retainedAcquisitions?: string[]
}

type NativeErrorDetails = {
  code: number
  domain: string
  message: string
  underlying?: NativeErrorDetails
}
export type WorkingCopyRefusal = {
  code: string
  message: string
  recoveryNeeded?: boolean
  transactionPath?: string
  nativeError?: NativeErrorDetails
}

export interface ManagedWorkingCopyNative extends NativeWorkingCopy {
  recover(
    root: string,
    expected: { remote: string; branch: string; nativeId?: string },
  ): Promise<void>
  prepare(
    root: string,
    remote: string,
    branch: string,
    credential: string,
    signal?: AcquisitionSignal,
  ): Promise<ManagedWorkingCopyIdentity>
  binding(root: string): Promise<ManagedWorkingCopyIdentity>
  reopen(root: string): Promise<ManagedWorkingCopyIdentity>
  fetch(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    credential: string,
    signal?: AcquisitionSignal,
  ): Promise<void | WorkingCopyRefusal>
  integrate(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    metadata?: WorkingCopyCommitMetadata,
  ): Promise<void | WorkingCopyRefusal>
  acknowledgeMerge(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    mergeId: string,
    resultEntries: MergeResultEntries,
  ): Promise<MergeAcknowledgment | WorkingCopyRefusal>
  completeMerge(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    mergeId: string,
    acknowledgmentId: string,
    metadata: WorkingCopyCommitMetadata,
  ): Promise<MergeCompletion | WorkingCopyRefusal>
  inspectMerge(root: string): Promise<unknown>
  readMergeSide(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    mergeId: string,
    path: string,
    side: RetainedMergeSide,
  ): Promise<unknown>
  captureMergeResult(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    mergeId: string,
  ): Promise<unknown>
  abortMerge(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    mergeId: string,
  ): Promise<void | WorkingCopyRefusal>
  publish(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    credential: string,
    signal?: AcquisitionSignal,
  ): Promise<void | WorkingCopyRefusal>
  commit(
    root: string,
    identity: ManagedWorkingCopyIdentity,
    metadata: WorkingCopyCommitMetadata,
  ): Promise<WorkingCopyCommitResult>
}

export type PreparedWorkingCopyTree = {
  treeOID: string
  parentOID: string
  branch: string
  unchanged: boolean
}

export type WorkingCopyCommitMetadata = {
  message: string
  author: { name: string; email: string }
}

export type WorkingCopyCommitResult =
  | { outcome: 'unchanged'; treeOID: string; parentOID: string; branch: string }
  | { outcome: 'committed'; treeOID: string; parentOID: string; branch: string; commitOID: string }

export interface NativeCommitPublication {
  commitWorkingCopy(
    root: string,
    remote: string,
    branch: string,
    policy: (rawPath: string) => number,
    metadata: WorkingCopyCommitMetadata,
    expectedNativeId?: string,
  ): Promise<WorkingCopyCommitResult>
}

export interface NativeTreePreparation {
  prepareWorkingCopyTree(
    root: string,
    remote: string,
    branch: string,
    policy: (rawPath: string) => number,
  ): Promise<PreparedWorkingCopyTree>
}

export interface NativeWorkingCopy {
  mergeStatus(root: string): Promise<WorkingCopyMerge | null>
  recoveryPending(root: string): Promise<boolean>
  canonicalRoot(root: string): Promise<string>
  identity(root: string): Promise<{ remotes: string[]; branch: string | null; attached: boolean }>
  candidates(root: string): Promise<Array<{ path: string }>>
  authorize(root: string, path: VaultRelPath): Promise<boolean>
  status(
    root: string,
    paths: VaultRelPath[],
  ): Promise<Array<{ path: string; staged: boolean; worktree: boolean; conflict: boolean }>>
}

function safePath(raw: string): VaultRelPath | null {
  if (mobileGitPathPolicy(raw) !== 1) return null
  const shown = shownPathOrNull(raw)
  return shown ? vaultRelPath(shown) : null
}

function nonemptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')
}

export function validWorkingCopyCommitMetadata(value: unknown): value is WorkingCopyCommitMetadata {
  if (!value || typeof value !== 'object') return false
  const metadata = value as Partial<WorkingCopyCommitMetadata>
  return (
    nonemptyText(metadata.message) &&
    !!metadata.author &&
    validGitActor(metadata.author.name) &&
    validGitActor(metadata.author.email)
  )
}

function validGitActor(value: unknown): value is string {
  return (
    nonemptyText(value) &&
    !/^[ ,:;"'\\]|[ ,:;"'\\]$/.test(value) &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0)
      return code < 32 || code === 127 || character === '<' || character === '>'
    })
  )
}

export function parseWorkingCopyCommitResult(
  value: unknown,
  expectedBranch: string,
): WorkingCopyCommitResult {
  const invalid = () => new Error('Native Git returned an invalid working-copy commit')
  if (typeof value !== 'object' || value === null) throw invalid()
  const { outcome, treeOID, parentOID, branch, commitOID } = value as Record<string, unknown>
  const oid = (id: unknown): id is string =>
    typeof id === 'string' && (id.length === 40 || id.length === 64) && !/[^0-9a-f]/i.test(id)
  if (
    !oid(treeOID) ||
    !oid(parentOID) ||
    treeOID.length !== parentOID.length ||
    branch !== expectedBranch
  )
    throw invalid()
  if (outcome === 'unchanged' && !('commitOID' in value))
    return { outcome, treeOID, parentOID, branch }
  if (outcome === 'committed' && oid(commitOID) && commitOID.length === treeOID.length)
    return { outcome, treeOID, parentOID, branch, commitOID }
  throw invalid()
}

/** @public */
export async function commitWorkingCopy(
  files: NativeFiles,
  native: Pick<NativeWorkingCopy, 'identity'> & NativeCommitPublication,
  vault: { remote: string; root: string; branch: string },
  metadata: WorkingCopyCommitMetadata,
): Promise<WorkingCopyCommitResult> {
  const { remote, root, branch } = vault
  const message = metadata?.message
  const name = metadata?.author?.name
  const email = metadata?.author?.email
  if (
    !nonemptyText(root) ||
    typeof remote !== 'string' ||
    !isRemote(remote) ||
    typeof branch !== 'string' ||
    !isValidWorkingCopyBranch(branch) ||
    !validWorkingCopyCommitMetadata(metadata)
  )
    throw new Error('Invalid working-copy commit request')
  return withVaultOperation(files, root, async (canonicalRoot) => {
    const identity = await native.identity(canonicalRoot)
    if (!identity.attached || identity.branch !== branch || !identity.remotes.includes(remote))
      throw new Error('Working copy identity does not match vault')
    const result = await native.commitWorkingCopy(
      canonicalRoot,
      remote,
      branch,
      mobileGitPathPolicy,
      {
        message,
        author: { name, email },
      },
    )
    return parseWorkingCopyCommitResult(result, branch)
  })
}

export async function prepareWorkingCopyTree(
  files: NativeFiles,
  native: Pick<NativeWorkingCopy, 'identity'> & NativeTreePreparation,
  vault: { remote: string; root: string; branch: string },
): Promise<PreparedWorkingCopyTree> {
  if (!isRemote(vault.remote) || !vault.branch) throw new Error('Invalid vault identity')
  return withVaultOperation(files, vault.root, async (root) => {
    const identity = await native.identity(root)
    if (
      !identity.attached ||
      identity.branch !== vault.branch ||
      !identity.remotes.includes(vault.remote)
    )
      throw new Error('Working copy identity does not match vault')
    const result = await native.prepareWorkingCopyTree(
      root,
      vault.remote,
      vault.branch,
      mobileGitPathPolicy,
    )
    if (
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(result.treeOID) ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(result.parentOID) ||
      result.branch !== vault.branch ||
      typeof result.unchanged !== 'boolean'
    )
      throw new Error('Native Git returned an invalid working-copy tree')
    return result
  })
}

export function createManagedWorkingCopy(
  native: ManagedWorkingCopyNative,
  vault: { remote: string; root: string; branch: string },
  credential?: string | (() => string | undefined),
) {
  const { remote, root, branch } = vault
  if (!isRemote(remote) || !isValidWorkingCopyBranch(branch))
    throw new Error('Invalid working copy request')
  let canonical: Promise<string> | undefined
  let acquiredNativeId: string | undefined
  const rootPath = () =>
    (canonical ??= native.canonicalRoot(root).catch((error: unknown) => {
      canonical = undefined
      throw error
    }))
  const recover = async (canonicalRoot: string) =>
    native.recover(canonicalRoot, { remote, branch, nativeId: acquiredNativeId })
  const assertIdentity = (identity: ManagedWorkingCopyIdentity) => {
    if (
      !identity ||
      typeof identity.nativeId !== 'string' ||
      !identity.nativeId ||
      identity.remote !== remote ||
      identity.branch !== branch ||
      (acquiredNativeId !== undefined && acquiredNativeId !== identity.nativeId)
    )
      throw new Error('Working copy identity does not match vault')
    acquiredNativeId ??= identity.nativeId
  }
  const requireCredential = () => {
    const token = typeof credential === 'function' ? credential() : credential
    if (!token) throw new Error('GitHub credential is required')
    return token
  }
  const captureMetadata = (metadata?: WorkingCopyCommitMetadata) => {
    const request =
      metadata === undefined
        ? undefined
        : {
            message: metadata.message,
            author: { name: metadata.author?.name, email: metadata.author?.email },
          }
    if (
      request &&
      (!nonemptyText(request.message) ||
        !validGitActor(request.author.name) ||
        !validGitActor(request.author.email))
    )
      throw new Error('Invalid working-copy commit request')
    return (
      request &&
      Object.freeze({ message: request.message, author: Object.freeze({ ...request.author }) })
    )
  }
  const integrateFetched = async (metadata?: WorkingCopyCommitMetadata) => {
    const request = captureMetadata(metadata)
    const root = await rootPath()
    return withVaultLock(root, async () => {
      await recover(root)
      const identity = await native.reopen(root)
      assertIdentity(identity)
      const integrated = await native.integrate(root, identity, request)
      if (integrated) throw Object.assign(new Error(integrated.message), { refusal: integrated })
      return await native.mergeStatus(root)
    })
  }
  const operate = async (action: 'fetch', options: AcquisitionOptions = {}) => {
    const { signal } = options
    throwIfAcquisitionCancelled(signal)
    const token = requireCredential()
    const root = await rootPath()
    return withVaultLock(root, async () => {
      throwIfAcquisitionCancelled(signal)
      await recover(root)
      throwIfAcquisitionCancelled(signal)
      const identity = await native.reopen(root)
      assertIdentity(identity)
      throwIfAcquisitionCancelled(signal)
      const result = await native[action](root, identity, token, signal)
      if (result) throw Object.assign(new Error(result.message), { refusal: result })
    })
  }
  return {
    async acquire(options: AcquisitionOptions = {}) {
      const { signal } = options
      throwIfAcquisitionCancelled(signal)
      const token = requireCredential()
      const root = await rootPath()
      throwIfAcquisitionCancelled(signal)
      return withVaultLock(root, async () => {
        throwIfAcquisitionCancelled(signal)
        await recover(root)
        throwIfAcquisitionCancelled(signal)
        const identity = await native.prepare(root, remote, branch, token, signal)
        assertIdentity(identity)
        return identity
      })
    },
    async reopen() {
      const root = await rootPath()
      return withVaultLock(root, async () => {
        await recover(root)
        const identity = await native.reopen(root)
        assertIdentity(identity)
        return identity
      })
    },
    fetch: (options?: AcquisitionOptions) => operate('fetch', options),
    fetchAndIntegrate: async (
      metadata?: WorkingCopyCommitMetadata,
      options: AcquisitionOptions = {},
    ) => {
      const { signal } = options
      throwIfAcquisitionCancelled(signal)
      const request = captureMetadata(metadata)
      const token = requireCredential()
      const root = await rootPath()
      return withVaultLock(root, async () => {
        throwIfAcquisitionCancelled(signal)
        await recover(root)
        throwIfAcquisitionCancelled(signal)
        const identity = await native.reopen(root)
        assertIdentity(identity)
        throwIfAcquisitionCancelled(signal)
        const fetched = await native.fetch(root, identity, token, signal)
        if (fetched) throw Object.assign(new Error(fetched.message), { refusal: fetched })
        throwIfAcquisitionCancelled(signal)
        const integrated = await native.integrate(root, identity, request)
        if (integrated) throw Object.assign(new Error(integrated.message), { refusal: integrated })
      })
    },
    integrateFetched,
    async acknowledgeMerge(mergeId: string, resultEntries: MergeResultEntries) {
      if (!exactMatch(mergeId, mergeUUID, 36)) throw new Error('Invalid merge identity')
      const entries = captureMergeResult(resultEntries)
      const root = await rootPath()
      return withVaultLock(root, async () => {
        const identity = await native.binding(root)
        assertIdentity(identity)
        const result = await native.acknowledgeMerge(root, identity, mergeId, entries)
        if (result && typeof result === 'object' && 'code' in result)
          throw Object.assign(new Error(result.message), { refusal: result })
        return parseMergeAcknowledgment(result, mergeId)
      })
    },
    async completeMerge(
      mergeId: string,
      acknowledgmentId: string,
      metadata: WorkingCopyCommitMetadata,
    ) {
      if (!exactMatch(mergeId, mergeUUID, 36) || !exactMatch(acknowledgmentId, mergeUUID, 36))
        throw new Error('Invalid merge or acknowledgment identity')
      const message = metadata?.message,
        name = metadata?.author?.name,
        email = metadata?.author?.email
      if (!nonemptyText(message) || !validGitActor(name) || !validGitActor(email))
        throw new Error('Invalid working-copy commit request')
      const request = Object.freeze({ message, author: Object.freeze({ name, email }) })
      const root = await rootPath()
      return withVaultLock(root, async () => {
        const identity = await native.binding(root)
        assertIdentity(identity)
        const merge = await native.mergeStatus(root)
        if (merge?.id !== mergeId) throw new Error('The requested merge is not active')
        const result = await native.completeMerge(
          root,
          identity,
          mergeId,
          acknowledgmentId,
          request,
        )
        if (result && typeof result === 'object' && 'code' in result)
          throw Object.assign(new Error(result.message), { refusal: result })
        try {
          return parseMergeCompletion(result, identity.branch, merge)
        } catch (error) {
          throw Object.assign(new Error('Invalid native merge completion'), {
            cause: error,
            refusal: { code: 'rejected', message: 'Invalid native merge completion' },
          })
        }
      })
    },
    async inspectMerge(): Promise<RetainedMergeInspection | null> {
      const root = await rootPath()
      return withVaultLock(root, async () => {
        const identity = await native.binding(root)
        assertIdentity(identity)
        const status = await native.mergeStatus(root)
        if (!status) return null
        if (!exactMatch(status.id, mergeUUID, 36))
          throw new Error('Invalid native retained merge inspection')
        return parseRetainedMergeInspection(await native.inspectMerge(root), identity, status.id)
      })
    },
    async readMergeSide(
      mergeId: string,
      path: string,
      side: RetainedMergeSide,
    ): Promise<RetainedMergeSideRead> {
      if (
        !exactMatch(mergeId, mergeUUID, 36) ||
        !safePath(path) ||
        !['base', 'ours', 'theirs'].includes(side)
      )
        throw new Error('Invalid retained merge side request')
      const root = await rootPath()
      return withVaultLock(root, async () => {
        const identity = await native.binding(root)
        assertIdentity(identity)
        const status = await native.mergeStatus(root)
        if (!status || status.id !== mergeId) throw new Error('The requested merge is not active')
        const value = await native.readMergeSide(root, identity, mergeId, path, side)
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new Error('Invalid native retained merge side')
        const result = value as Record<string, unknown>
        if (
          result.present === false &&
          result.bytes === null &&
          result.mode === null &&
          result.oid === undefined &&
          Object.keys(result).length === 3
        )
          return { present: false, bytes: null, mode: null, oid: null }
        if (
          Object.keys(result).length !== 5 ||
          result.present !== true ||
          result.path !== path ||
          typeof result.bytes !== 'string' ||
          (result.mode !== 0o100644 && result.mode !== 0o100755) ||
          !exactMatch(result.oid, mergeOID, 40) ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(result.bytes)
        )
          throw new Error('Invalid native retained merge side')
        if (result.bytes.length > 4 * Math.ceil((128 * 1024 * 1024) / 3))
          throw new Error('Invalid native retained merge side')
        return {
          present: true,
          bytes: decodeBase64(result.bytes),
          mode: result.mode,
          oid: result.oid,
        }
      })
    },
    async captureMergeResult(mergeId: string): Promise<MergeResultEntries> {
      if (!exactMatch(mergeId, mergeUUID, 36)) throw new Error('Invalid merge identity')
      const root = await rootPath()
      return withVaultLock(root, async () => {
        const identity = await native.binding(root)
        assertIdentity(identity)
        const status = await native.mergeStatus(root)
        if (!status || status.id !== mergeId) throw new Error('The requested merge is not active')
        const captured = await native.captureMergeResult(root, identity, mergeId)
        if (!captured || typeof captured !== 'object' || Array.isArray(captured))
          throw new Error('Invalid native merge result capture')
        const result = captured as Record<string, unknown>
        if (
          Object.keys(result).length !== 2 ||
          result.mergeId !== mergeId ||
          !result.entries ||
          typeof result.entries !== 'object' ||
          Array.isArray(result.entries)
        )
          throw new Error('Invalid native merge result capture')
        return captureMergeResult(result.entries as MergeResultEntries)
      })
    },
    async abortMerge(mergeId: string) {
      if (!exactMatch(mergeId, mergeUUID, 36)) throw new Error('Invalid merge identity')
      const root = await rootPath()
      return withVaultLock(root, async () => {
        const identity = await native.binding(root)
        assertIdentity(identity)
        const result = await native.abortMerge(root, identity, mergeId)
        if (result) throw Object.assign(new Error(result.message), { refusal: result })
      })
    },
    commitLocal: async (metadata: WorkingCopyCommitMetadata) => {
      const request = captureMetadata(metadata)
      if (!request) throw new Error('Invalid working-copy commit request')
      const root = await rootPath()
      return withVaultLock(root, async () => {
        const initial = await native.binding(root)
        assertIdentity(initial)
        await recover(root)
        const identity = await native.reopen(root)
        assertIdentity(identity)
        if (identity.nativeId !== initial.nativeId)
          throw new Error('Working copy identity changed during recovery')
        const merge = await native.mergeStatus(root)
        if (merge)
          throw Object.assign(new Error('A retained merge is active'), {
            refusal: { code: 'retained-merge', message: 'A retained merge is active' },
          })
        const result = await native.commit(root, identity, request)
        try {
          return parseWorkingCopyCommitResult(result, branch)
        } catch (error) {
          throw Object.assign(new Error('Invalid native working-copy commit'), {
            cause: error,
            refusal: { code: 'rejected', message: 'Invalid native working-copy commit' },
          })
        }
      })
    },
    publish: async (metadata?: WorkingCopyCommitMetadata, options: AcquisitionOptions = {}) => {
      const { signal } = options
      throwIfAcquisitionCancelled(signal)
      const request = captureMetadata(metadata)
      const token = requireCredential()
      const root = await rootPath()
      return withVaultLock(root, async () => {
        throwIfAcquisitionCancelled(signal)
        await recover(root)
        throwIfAcquisitionCancelled(signal)
        const identity = await native.reopen(root)
        assertIdentity(identity)
        throwIfAcquisitionCancelled(signal)
        const activeMerge = await native.mergeStatus(root)
        if (activeMerge)
          throw Object.assign(new Error('A retained merge is active'), {
            refusal: { code: 'retained-merge', message: 'A retained merge is active' },
          })
        const attemptPublish = async (binding: ManagedWorkingCopyIdentity) => {
          throwIfAcquisitionCancelled(signal)
          const result = await native.publish(root, binding, token, signal)
          if (result) throw Object.assign(new Error(result.message), { refusal: result })
        }
        try {
          await attemptPublish(identity)
        } catch (error) {
          const refusal =
            typeof error === 'object' && error !== null && 'refusal' in error
              ? (error as { refusal?: WorkingCopyRefusal }).refusal
              : undefined
          if (refusal?.code !== 'non-fast-forward') throw error
          throwIfAcquisitionCancelled(signal)
          const fetched = await native.fetch(root, identity, token, signal)
          if (fetched) throw Object.assign(new Error(fetched.message), { refusal: fetched })
          throwIfAcquisitionCancelled(signal)
          const current = await native.reopen(root)
          assertIdentity(current)
          throwIfAcquisitionCancelled(signal)
          const integrated = await native.integrate(root, current, request)
          if (integrated)
            throw Object.assign(new Error(integrated.message), { refusal: integrated })
          throwIfAcquisitionCancelled(signal)
          const retainedMerge = await native.mergeStatus(root)
          if (retainedMerge)
            throw Object.assign(new Error('Integration retained a merge'), {
              refusal: { code: 'retained-merge', message: 'Integration retained a merge' },
            })
          const retryIdentity = await native.reopen(root)
          assertIdentity(retryIdentity)
          await attemptPublish(retryIdentity)
        }
      })
    },
  }
}

export function createWorkingCopy(
  native: NativeWorkingCopy,
  vault: {
    remote: string
    root: string
    branch: string
  },
) {
  if (!isRemote(vault.remote)) throw new Error('Invalid vault identity')
  let canonical: Promise<string> | undefined
  const rootPath = () => (canonical ??= native.canonicalRoot(vault.root))

  return {
    async status(): Promise<WorkingCopyStatus> {
      const root = await rootPath()
      return withVaultLock(root, async () => {
        if (await native.recoveryPending(root))
          throw Object.assign(new Error('Vault recovery is pending'), {
            refusal: {
              code: 'recovery-needed',
              message: 'Vault recovery is pending',
              recoveryNeeded: true,
            },
          })
        const identity = await native.identity(root)
        if (
          !identity.attached ||
          identity.branch !== vault.branch ||
          !identity.remotes.includes(vault.remote)
        )
          throw new Error('Working copy identity does not match vault')
        const candidates = await native.candidates(root)
        const authorized: VaultRelPath[] = []
        for (const candidate of candidates) {
          const path = safePath(candidate.path)
          if (path && (await native.authorize(root, path))) authorized.push(path)
        }
        const changes = await native.status(root, authorized)
        return {
          merge: await native.mergeStatus(root),
          changes: changes
            .map((change) => ({ ...change, path: safePath(change.path) }))
            .filter((change) => authorized.includes(change.path as VaultRelPath))
            .filter((change): change is WorkingCopyChange => change.path !== null)
            .sort((left, right) => left.path.localeCompare(right.path)),
        }
      })
    },
  }
}

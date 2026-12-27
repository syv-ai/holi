import { rewriteNoteMoveLinks } from '@holi/shared/markdown-move-links'
import type { NoteMetadata } from './note-metadata'
import {
  validWorkingCopyCommitMetadata,
  throwIfAcquisitionCancelled,
  type AcquisitionOptions,
  type WorkingCopyCommitMetadata,
  type WorkingCopyCommitResult,
  type WorkingCopyStatus,
  type RetainedMergeInspection,
  type RetainedMergeSide,
  type RetainedMergeSideRead,
  type MergeResultEntries,
  type MergeAcknowledgment,
  type MergeCompletion,
} from './working-copy'
import { markdownBody } from '@holi/shared/markdown-body'
import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isRemote,
  isSecretPath,
  isValidWorkingCopyBranch,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared/mobile-path-safety'
import { utf8Decode, utf8Encode } from './utf8'

type Settings = {
  get(key: string): string | undefined
  set(key: string, value: string): void
  remove(key: string): void
  keys?(): string[]
}
type Stored = { path: VaultRelPath; bytes: Uint8Array; revision: string }
type Storage = {
  read(path: VaultRelPath): Promise<Stored>
  save(path: VaultRelPath, bytes: Uint8Array, revision: string): Promise<Stored>
  entries?(): Promise<Array<{ path: VaultRelPath; kind: 'file' | 'directory' }>>
  move?(from: VaultRelPath, to: VaultRelPath, revision: string): Promise<Stored>
}
export type NoteDraftState = {
  currentLFBody: string
  savedSource: string
  dirty: boolean
  saving: boolean
  durability: 'saved-file' | 'durable-draft' | 'memory-only'
  error?: string
  editable: boolean
  recoveredLFBodies?: string[]
  relocationPending?: boolean
}
export type NoteDraftHandle = {
  getState(): NoteDraftState
  subscribe(listener: (state: NoteDraftState) => void): () => void
  change(body: string): void
  replaceIfCurrent?(expectedBody: string, expectedSource: string, body: string): boolean
  approveIfCurrent?(
    expectedBody: string,
    expectedSource: string,
    body: string,
    stillCurrent?: () => boolean,
  ): Promise<boolean>
  flush(): Promise<void>
  retry(): Promise<void>
  reloadSaved?(): Promise<void>
}
export type NoteMoveResult = {
  path: VaultRelPath
  draft: NoteDraftHandle
  metadataError?: string
  recoveryError?: string
}
type Candidate = { source: string; body: string; revision: string }
type DraftRecord = {
  version: 3
  remote: string
  branch: string
  path: string
  basis: string
  source: string
  revision: string
  savedBody: string
  body: string
  candidate?: Candidate
  recovered?: string[]
  unresolved?: true
  resolutionMergeId?: string
  priorBody?: { basis: string; body: string }
}
const prefix = 'holi.mobile.note-draft.v2:'
const keyFor = (remote: string, branch: string, path: VaultRelPath) =>
  `${prefix}${encodeURIComponent(remote)}:${encodeURIComponent(branch)}:${encodeURIComponent(path)}`
const publicMarkdown = (path: string) =>
  path.toLowerCase().endsWith('.md') &&
  !path.split('/').some((part) => part.startsWith('.')) &&
  !isLocalOnlyPath(path) &&
  !isSecretPath(path) &&
  !isInIgnoredDir(path)
const resolutionSource = (basis: string, body: string) =>
  markdownBody(basis, 'source').replace(
    basis.startsWith('\uFEFF') ? body.replace(/^\uFEFF/, '') : body,
  )
const resolutionBody = (source: string) => source.replace(/\r\n|\r/g, '\n')

function parseRecord(raw: string, remote: string, branch: string, path: VaultRelPath): DraftRecord {
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object') throw new Error('Invalid draft record')
  const record = value as Partial<DraftRecord>
  const fields = [
    'version',
    'remote',
    'branch',
    'path',
    'basis',
    'source',
    'revision',
    'savedBody',
    'body',
    'candidate',
    'recovered',
    'unresolved',
    'resolutionMergeId',
    'priorBody',
  ]
  if (
    Object.keys(value).some((field) => !fields.includes(field)) ||
    fields.some(
      (field) =>
        !['candidate', 'recovered', 'unresolved', 'resolutionMergeId', 'priorBody'].includes(
          field,
        ) && !(field in value),
    )
  )
    throw new Error('Invalid draft record')
  if (
    record.version !== 3 ||
    record.remote !== remote ||
    record.branch !== branch ||
    record.path !== path ||
    typeof record.basis !== 'string' ||
    typeof record.source !== 'string' ||
    typeof record.revision !== 'string' ||
    !record.revision ||
    typeof record.savedBody !== 'string' ||
    typeof record.body !== 'string' ||
    record.body.includes('\r') ||
    (record.unresolved !== undefined && record.unresolved !== true) ||
    (record.resolutionMergeId !== undefined &&
      (typeof record.resolutionMergeId !== 'string' || !record.resolutionMergeId))
  )
    throw new Error('Invalid draft record')
  if (
    record.recovered !== undefined &&
    (!Array.isArray(record.recovered) ||
      record.recovered.some((body) => typeof body !== 'string' || body.includes('\r')))
  )
    throw new Error('Invalid draft record')
  if (
    record.priorBody !== undefined &&
    (!record.resolutionMergeId ||
      !record.priorBody ||
      typeof record.priorBody.basis !== 'string' ||
      typeof record.priorBody.body !== 'string' ||
      record.priorBody.body.includes('\r'))
  )
    throw new Error('Invalid draft record')
  const projection = record.resolutionMergeId ? undefined : markdownBody(record.basis)
  if (
    record.savedBody.includes('\r') ||
    (projection
      ? projection.replace(record.savedBody) !== record.source
      : record.body.includes('\0') ||
        resolutionSource(record.basis, record.savedBody) !== record.source)
  )
    throw new Error('Invalid draft record')
  if (record.candidate !== undefined) {
    const c = record.candidate
    if (
      !c ||
      typeof c.source !== 'string' ||
      typeof c.body !== 'string' ||
      typeof c.revision !== 'string' ||
      !c.revision ||
      c.body.includes('\r') ||
      c.revision !== record.revision ||
      (projection
        ? projection.replace(c.body) !== c.source
        : resolutionSource(record.basis, c.body) !== c.source)
    )
      throw new Error('Invalid draft record')
  }
  return record as DraftRecord
}

function classifySyncFailure(error: unknown) {
  if (
    typeof error === 'object' &&
    error !== null &&
    'cancelled' in error &&
    (error as { cancelled?: unknown }).cancelled === true
  )
    return 'cancelled'
  const refusal =
    typeof error === 'object' && error !== null && 'refusal' in error
      ? (error as { refusal?: { code?: string } }).refusal
      : undefined
  if (refusal?.code === 'transport') return 'transport'
  if (refusal?.code === 'permission') return 'permission'
  if (refusal?.code === 'retained-merge') return 'conflict'
  return 'local'
}

export function createNoteDrafts(options: {
  remote: string
  branch: string
  storage: Storage
  settings: Settings
  metadataFor?: () => NoteMetadata
  commitWorkingCopy?: (metadata: WorkingCopyCommitMetadata) => Promise<WorkingCopyCommitResult>
  publishWorkingCopy?: (
    metadata: WorkingCopyCommitMetadata,
    options?: AcquisitionOptions,
  ) => Promise<void>
  integrateFetched?: (metadata: WorkingCopyCommitMetadata) => Promise<WorkingCopyStatus['merge']>
  fetchWorkingCopy?: (options?: AcquisitionOptions) => Promise<void>
  workingCopyStatus?: () => Promise<WorkingCopyStatus>
  inspectMerge?: () => Promise<RetainedMergeInspection | null>
  readMergeSide?: (
    mergeId: string,
    path: string,
    side: RetainedMergeSide,
  ) => Promise<RetainedMergeSideRead>
  recoverBeforeCheckpoint?: () => Promise<void>
  captureMergeResult?: (mergeId: string) => Promise<MergeResultEntries>
  acknowledgeMerge?: (mergeId: string, entries: MergeResultEntries) => Promise<MergeAcknowledgment>
  completeMerge?: (
    mergeId: string,
    acknowledgmentId: string,
    metadata: WorkingCopyCommitMetadata,
  ) => Promise<MergeCompletion>
  abortMerge?: (mergeId: string) => Promise<void>
}) {
  if (!isRemote(options.remote)) throw new Error('Invalid vault identity')
  if (!isValidWorkingCopyBranch(options.branch)) throw new Error('Invalid branch')
  const remote = options.remote.toLowerCase()
  let editVersion = 0
  let relocationRequests = 0
  const requests = new Map<string, Promise<NoteDraftHandle>>()
  let operations: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const task = operations.then(work)
    operations = task.catch(() => {})
    return task
  }
  const controls = new WeakMap<
    NoteDraftHandle,
    {
      snapshot(): DraftRecord
      retire(): void
      memoryOnly(): void
      flush(): Promise<void>
      adopt(record: DraftRecord): void
      stale(error: string): void
    }
  >()
  const forwarded = new WeakMap<NoteDraftHandle, NoteDraftHandle>()
  const currentHandle = (handle: NoteDraftHandle) => forwarded.get(handle)
  const handles = new Map<string, NoteDraftHandle>()
  const openings = new Map<string, Promise<NoteDraftHandle>>()
  const listeners = new Map<NoteDraftHandle, Set<(state: NoteDraftState) => void>>()
  const latestHandle = (handle: NoteDraftHandle): NoteDraftHandle => {
    const next = forwarded.get(handle)
    return next ? latestHandle(next) : handle
  }
  const notify = (handle: NoteDraftHandle) => {
    const state = handle.getState()
    for (const [subscribed, callbacks] of listeners) {
      if (latestHandle(subscribed) === latestHandle(handle))
        for (const listener of callbacks) listener(state)
    }
  }
  const open = async (
    pathInput: string,
    resolutionMergeId?: string,
    validatedSaved?: Stored,
  ): Promise<NoteDraftHandle> => {
    let path = vaultRelPath(pathInput)
    if (!publicMarkdown(path)) throw new Error(`Not a public Markdown note: ${path}`)
    let key = keyFor(remote, options.branch, path)
    const existing = handles.get(key)
    const existingRecord = existing && controls.get(existing)?.snapshot()
    const switching = existing && existingRecord?.resolutionMergeId !== resolutionMergeId
    if (existing) {
      const state = existing.getState()
      if (state.dirty || state.saving || state.error) {
        if (!switching) return existing
        if (!resolutionMergeId || state.error || state.saving) {
          if (!existingRecord?.resolutionMergeId || resolutionMergeId)
            throw new Error('A retained draft blocks this open')
        }
      }
    }
    const opening = openings.get(key)
    if (opening) return opening
    const openingTask = (async () => {
      let raw: string | undefined
      try {
        raw = options.settings.get(key)
      } catch {
        return blockedHandle('', '', 'Draft recovery unavailable', 'memory-only')
      }
      let record: DraftRecord | undefined
      if (raw !== undefined) {
        try {
          record = parseRecord(raw, remote, options.branch, path)
        } catch {
          const failed = blockedHandle('', '', 'Draft recovery unavailable', 'memory-only')
          handles.set(key, failed)
          return failed
        }
      }
      const previousMerge = record?.resolutionMergeId ?? existingRecord?.resolutionMergeId
      if (
        previousMerge &&
        existingRecord?.resolutionMergeId === previousMerge &&
        existingRecord.body !== record?.body
      )
        record = existingRecord
      if (previousMerge && previousMerge !== resolutionMergeId) {
        if (!options.inspectMerge) throw new Error('Merge inspection unavailable')
        const active = await options.inspectMerge()
        if (active?.id === previousMerge) throw new Error('A retained resolution blocks this open')
        if (existingRecord?.resolutionMergeId) {
          controls.get(existing!)?.retire()
          record = controls.get(existing!)?.snapshot() ?? record
        }
      }
      let saved: Stored
      try {
        saved = validatedSaved ?? (await options.storage.read(path))
      } catch {
        if (record) {
          const failed = blockedHandle(
            record.body,
            record.source,
            'Note could not be read',
            'durable-draft',
          )
          handles.set(key, failed)
          return failed
        }
        throw new Error('Note could not be read')
      }
      if (
        existing &&
        !switching &&
        (existing.getState().dirty || existing.getState().saving || existing.getState().error)
      ) {
        handles.set(key, existing)
        return existing
      }
      const source = utf8Decode(saved.bytes)
      const fullSource = resolutionMergeId !== undefined
      let recovered = record?.recovered ?? []
      let unresolved = record?.unresolved
      if (record && record.resolutionMergeId !== resolutionMergeId) {
        if (record.resolutionMergeId) {
          if (record.body !== record.savedBody || record.candidate)
            recovered = [...recovered, record.body]
          const prior = record.priorBody
          const reuse =
            !fullSource && prior && markdownBody(prior.basis).replace(prior.body) === source
          let body: string
          try {
            body = fullSource
              ? resolutionBody(source)
              : reuse
                ? prior.body
                : markdownBody(source).text
          } catch {
            return blockedHandle(record.body, source, 'Draft recovery unavailable', 'durable-draft')
          }
          record = {
            ...record,
            basis: reuse ? prior.basis : source,
            source,
            revision: saved.revision,
            body,
            savedBody: body,
            recovered,
            candidate: undefined,
            priorBody: undefined,
            resolutionMergeId,
          }
          options.settings.set(key, JSON.stringify(record))
        } else if (
          record.body === record.savedBody &&
          !record.candidate &&
          (record.source !== source || record.revision !== saved.revision)
        ) {
          record = undefined
        } else {
          if (
            record.candidate ||
            record.source !== source ||
            record.revision !== saved.revision ||
            record.body.includes('\0') ||
            markdownBody(record.basis).replace(record.savedBody) !== source
          )
            throw new Error('Draft recovery is unresolved')
          record = {
            ...record,
            basis: source,
            priorBody: { basis: record.basis, body: record.body },
            savedBody: resolutionBody(source),
            body: resolutionBody(markdownBody(record.basis).replace(record.body)),
            resolutionMergeId,
          }
          options.settings.set(key, JSON.stringify(record))
        }
      }
      let projection: ReturnType<typeof markdownBody> | undefined
      try {
        if (fullSource) {
          if (record && source !== record.source && source !== record.candidate?.source)
            throw new Error('Resolution source changed')
        } else projection = markdownBody(record?.basis ?? source)
      } catch {
        return blockedHandle(
          record?.body ?? '',
          source,
          'Draft recovery unavailable',
          'memory-only',
        )
      }
      let staleSource = false
      let candidateReconciled = false
      if (record) {
        const intent =
          record.body !== record.savedBody || !!record.candidate || record.unresolved === true
        if (!intent) {
          if (source !== record.source || saved.revision !== record.revision) record = undefined
        } else if (record.candidate && source === record.candidate.source) {
          candidateReconciled = true
          record = {
            ...record,
            source,
            revision: saved.revision,
            savedBody: record.candidate.body,
            candidate: undefined,
          }
        } else if (source !== record.source || saved.revision !== record.revision) {
          staleSource = true
        }
      }
      if (!record) {
        try {
          projection = fullSource ? undefined : markdownBody(source)
        } catch {
          return blockedHandle('', source, 'Note content is unavailable', 'memory-only')
        }
      }
      let basis = record?.basis ?? source
      let revision = record?.revision ?? saved.revision
      let savedSource = record?.source ?? source
      let savedBody = record?.savedBody ?? projection?.text ?? resolutionBody(source)
      let currentBody = record?.body ?? projection?.text ?? resolutionBody(source)
      let candidate = record?.candidate
      let error: string | undefined = staleSource
        ? 'Saved note changed; draft was not replayed'
        : undefined
      let dirty = currentBody !== savedBody || !!candidate
      let saving = false
      let durability: NoteDraftState['durability'] = dirty ? 'durable-draft' : 'saved-file'
      let writeFailed = false
      let automaticBlocked = false
      let retired = false
      let stale = staleSource
      let generation = 0
      let serial: Promise<void> = Promise.resolve()
      let timer: ReturnType<typeof setTimeout> | undefined
      const schedule = (delay = 500) => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = undefined
          if (!automaticBlocked)
            void enqueue(async () => {
              await recoverPending()
              await flush(true)
            }).catch(() => {})
        }, delay)
      }
      const state = (): NoteDraftState => ({
        currentLFBody: currentBody,
        savedSource,
        dirty,
        saving,
        durability,
        error,
        editable: !stale,
        recoveredLFBodies: [...recovered],
        ...(relocationPending(path) ? { relocationPending: true } : {}),
      })
      const serialize = () =>
        JSON.stringify({
          version: 3,
          remote,
          branch: options.branch,
          path,
          basis,
          source: savedSource,
          revision,
          savedBody,
          body: currentBody,
          ...(candidate ? { candidate } : {}),
          ...(recovered.length ? { recovered } : {}),
          ...(unresolved !== undefined ? { unresolved } : {}),
          ...(resolutionMergeId ? { resolutionMergeId, priorBody: record?.priorBody } : {}),
        } satisfies DraftRecord)
      const persist = () => {
        const next = serialize()
        try {
          options.settings.set(key, next)
          writeFailed = false
          durability = dirty || candidate ? 'durable-draft' : 'saved-file'
          if (!automaticBlocked && !dirty && !candidate) error = undefined
          return true
        } catch {
          writeFailed = true
          durability = 'memory-only'
          error = 'Draft persistence failed'
          return false
        }
      }
      const handle: NoteDraftHandle = {
        subscribe(listener) {
          let subscriptions = listeners.get(handle)
          if (!subscriptions) listeners.set(handle, (subscriptions = new Set()))
          subscriptions.add(listener)
          listener(handle.getState())
          return () => {
            subscriptions?.delete(listener)
            if (!subscriptions?.size) listeners.delete(handle)
          }
        },
        getState: () => {
          const current = currentHandle(handle)
          return current && current !== handle ? current.getState() : state()
        },
        approveIfCurrent(expectedBody, expectedSource, body, stillCurrent = () => true) {
          if (currentHandle(handle)) return Promise.resolve(false)
          return enqueue(async () => {
            await recoverPending()
            const snapshot = state()
            if (
              !snapshot.editable ||
              snapshot.error ||
              snapshot.relocationPending ||
              snapshot.currentLFBody !== expectedBody ||
              snapshot.savedSource !== expectedSource ||
              !stillCurrent()
            )
              return false
            const latest = await options.storage.read(path)
            if (
              utf8Decode(latest.bytes) !== expectedSource ||
              latest.revision !== revision ||
              !stillCurrent()
            )
              return false
            handle.change(body)
            return true
          }).then(async (accepted) => {
            if (accepted) await handle.flush()
            return accepted
          })
        },
        replaceIfCurrent(expectedBody, expectedSource, body) {
          const current = currentHandle(handle)
          if (current && current !== handle)
            return current.replaceIfCurrent?.(expectedBody, expectedSource, body) ?? false
          const snapshot = state()
          if (
            !snapshot.editable ||
            snapshot.error ||
            snapshot.relocationPending ||
            snapshot.currentLFBody !== expectedBody ||
            snapshot.savedSource !== expectedSource
          )
            return false
          handle.change(body)
          return true
        },
        change(body) {
          const current = currentHandle(handle)
          if (current && current !== handle) return current.change(body)
          if (retired) throw new Error('Retained resolution is settled')
          if (stale) throw new Error('Saved note changed')
          if (body === currentBody && !writeFailed) return
          if (fullSource && /[\0\uD800-\uDFFF]/u.test(body))
            throw new Error('Resolution requires UTF-8 text')
          if (body.includes('\r')) throw new Error('Native Markdown body must use LF line endings')
          generation++
          editVersion++
          currentBody = body
          dirty = currentBody !== savedBody || !!candidate
          persist()
          notify(handle)
          if (dirty && !error) schedule()
          else if (!dirty && timer) {
            clearTimeout(timer)
            timer = undefined
          }
        },
        reloadSaved() {
          if (fullSource || retired) return Promise.reject(new Error('Reopen the retained merge'))
          const current = currentHandle(handle)
          if (current && current !== handle)
            return current.reloadSaved?.() ?? Promise.reject(new Error('Draft recovery is blocked'))
          const task = enqueue(async () => {
            await recoverPending()
            return serial.then(async () => {
              if (!stale) throw new Error('Saved note reload requires a stale draft')
              try {
                const latest = await options.storage.read(path)
                const source = utf8Decode(latest.bytes)
                const body = markdownBody(source).text
                const retained = [...recovered, currentBody]
                options.settings.set(
                  key,
                  JSON.stringify({
                    version: 3,
                    remote,
                    branch: options.branch,
                    path,
                    basis: source,
                    source,
                    revision: latest.revision,
                    savedBody: body,
                    body,
                    recovered: retained,
                  } satisfies DraftRecord),
                )
                basis = savedSource = source
                revision = latest.revision
                savedBody = currentBody = body
                unresolved = undefined
                recovered = retained
                candidate = undefined
                dirty = saving = stale = writeFailed = automaticBlocked = false
                durability = 'saved-file'
                error = undefined
                generation++
              } catch (cause) {
                error = cause instanceof Error ? cause.message : 'Draft recovery could not be saved'
                throw cause
              } finally {
                notify(handle)
              }
            })
          })
          return task
        },
        retry() {
          automaticBlocked = false
          error = undefined
          notify(handle)
          return handle.flush()
        },
        flush() {
          return enqueue(async () => {
            await recoverPending()
            await flush()
          })
        },
      }
      const flush = (automatic = false): Promise<void> => {
        if (retired) return Promise.resolve()
        const current = currentHandle(handle)
        if (current && current !== handle) return controls.get(current)?.flush() ?? current.flush()
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        const task = serial.then(async () => {
          const assertResolutionActive = async () => {
            if (!fullSource || !resolutionMergeId) return
            const active = await options.inspectMerge?.()
            if (!active || active.id !== resolutionMergeId)
              throw new Error('Retained merge identity changed')
          }
          if (automatic && automaticBlocked) return
          if (writeFailed && !persist()) {
            notify(handle)
            throw new Error('Draft persistence failed')
          }
          if (!dirty && !candidate) {
            if (!automatic && !stale) {
              automaticBlocked = false
              error = undefined
              notify(handle)
            }
            return
          }
          saving = true
          error = undefined
          notify(handle)
          try {
            let current = await options.storage.read(path)
            let currentSource = utf8Decode(current.bytes)
            if (candidate) {
              if (currentSource === candidate.source) {
                savedSource = candidate.source
                revision = current.revision
                savedBody = candidate.body
                candidate = undefined
                dirty = currentBody !== savedBody
                if (!persist()) throw new Error('Draft persistence failed')
              } else if (currentSource !== savedSource || current.revision !== revision) {
                throw new Error('Saved note changed')
              }
            } else if (currentSource !== savedSource || current.revision !== revision) {
              throw new Error('Saved note changed')
            }
            if (!dirty) return
            if (!fullSource && options.inspectMerge) {
              const active = await options.inspectMerge()
              if (
                active?.conflicts.some(({ base, ours, theirs }) =>
                  [base, ours, theirs].some((stage) => stage?.path === path),
                )
              ) {
                try {
                  await checkResolutionConflicts(active.id)
                } catch {
                  throw new Error('Draft kept on this device. Review the merge in Settings.')
                }
              }
            }
            const body = currentBody
            const captured = generation
            const target = fullSource
              ? resolutionSource(basis, body)
              : markdownBody(basis).replace(body)
            candidate = { source: target, body, revision }
            if (!persist()) {
              candidate = undefined
              throw new Error('Draft persistence failed')
            }
            current = await options.storage.read(path)
            await assertResolutionActive()
            currentSource = utf8Decode(current.bytes)
            if (candidate && currentSource !== savedSource) throw new Error('Saved note changed')
            const published = await options.storage.save(path, utf8Encode(target), revision)
            await assertResolutionActive()
            const publishedSource = utf8Decode(published.bytes)
            savedSource = publishedSource
            revision = published.revision
            savedBody = body
            candidate = undefined
            dirty = currentBody !== savedBody
            unresolved = undefined
            if (!persist()) throw new Error('Draft persistence failed')
            if (generation === captured && currentBody === savedBody) dirty = false
            automaticBlocked = false
            notify(handle)
            if (dirty) schedule(0)
          } catch (cause) {
            automaticBlocked = true
            if (timer) {
              clearTimeout(timer)
              timer = undefined
            }
            error = cause instanceof Error ? cause.message : 'Note save failed'
            if (error === 'Saved note changed') stale = true
            else if (candidate) {
              const latest = await options.storage.read(path).catch(() => undefined)
              if (latest) {
                const latestSource = utf8Decode(latest.bytes)
                if (latestSource !== savedSource && latestSource !== candidate.source) {
                  stale = true
                  error = 'Saved note changed'
                }
              }
            }
            notify(handle)
            throw cause
          } finally {
            saving = false
            notify(handle)
          }
        })
        serial = task.catch(() => {})
        return task
      }
      controls.set(handle, {
        retire() {
          retired = stale = automaticBlocked = true
          if (timer) clearTimeout(timer)
        },
        memoryOnly() {
          durability = 'memory-only'
          error = 'Draft persistence failed'
          notify(handle)
        },
        snapshot: () => JSON.parse(serialize()) as DraftRecord,
        flush: () => flush(),
        stale(message) {
          stale = true
          automaticBlocked = true
          error = message
          recovered = [...recovered, currentBody]
          unresolved = true
          persist()
          notify(handle)
        },
        adopt(next) {
          const previousKey = key
          path = vaultRelPath(next.path)
          key = keyFor(remote, options.branch, path)
          basis = next.basis
          savedSource = next.source
          revision = next.revision
          savedBody = next.savedBody
          currentBody = next.body
          recovered = next.recovered ?? []
          unresolved = next.unresolved
          candidate = undefined
          dirty = currentBody !== savedBody
          stale = automaticBlocked = writeFailed = false
          error = undefined
          handles.delete(previousKey)
          handles.set(key, handle)
          persist()
          notify(handle)
          if (dirty && !error) schedule()
        },
      })
      if (existing) {
        if (switching) {
          controls.get(existing)?.retire()
          notify(existing)
        } else forwarded.set(existing, handle)
      }
      handles.set(key, handle)
      if (candidateReconciled) persist()
      if (dirty && !error) schedule()
      return handle
    })()
    openings.set(key, openingTask)
    try {
      return await openingTask
    } finally {
      openings.delete(key)
    }
  }
  type Evidence = {
    version: 1
    remote: string
    branch: string
    from: VaultRelPath
    to: VaultRelPath
    notes: Array<{ record: DraftRecord; after: string }>
    settled?: true
  }
  const moveKey = `holi.mobile.note-move.v1:${encodeURIComponent(remote)}:${encodeURIComponent(options.branch)}`
  const rewrite = (source: string, path: string, from: string, to: string) =>
    rewriteNoteMoveLinks(source, path, from, to)
  const readEvidence = (): Evidence | undefined => {
    const raw = options.settings.get(moveKey)
    if (raw === undefined) return undefined
    const value = JSON.parse(raw) as Evidence
    if (
      value.version !== 1 ||
      value.remote !== remote ||
      value.branch !== options.branch ||
      vaultRelPath(value.from) !== value.from ||
      vaultRelPath(value.to) !== value.to ||
      !publicMarkdown(value.from) ||
      !publicMarkdown(value.to) ||
      value.from === value.to ||
      (value.settled !== undefined && value.settled !== true) ||
      !Array.isArray(value.notes) ||
      !value.notes.length
    )
      throw new Error('Invalid relocation recovery')
    const seen = new Set<string>()
    for (const note of value.notes) {
      const path = vaultRelPath(note.record.path)
      const record = parseRecord(JSON.stringify(note.record), remote, options.branch, path)
      if (
        !publicMarkdown(path) ||
        path === value.to ||
        seen.has(path) ||
        note.after !== rewrite(record.source, path, value.from, value.to) ||
        record.candidate
      )
        throw new Error('Invalid relocation recovery')
      seen.add(path)
    }
    if (!seen.has(value.from)) throw new Error('Missing relocation source')
    return value
  }
  const relocationPending = (path: VaultRelPath): boolean => {
    try {
      return readEvidence()?.to === path
    } catch {
      return true
    }
  }
  const rewrittenBody = (record: DraftRecord, evidence: Evidence, body = record.body): string => {
    const projection = markdownBody(record.basis)
    const prefix = projection.replace(body ? '\0' : '')
    const head = rewrite(
      body ? prefix.slice(0, -1) : prefix,
      record.path,
      evidence.from,
      evidence.to,
    )
    return rewrite(projection.replace(body), record.path, evidence.from, evidence.to)
      .slice(head.length)
      .replace(/\r\n|\r/g, '\n')
  }
  const transform = (record: DraftRecord, evidence: Evidence, saved: Stored): DraftRecord => ({
    ...record,
    path: saved.path,
    basis: rewrite(record.basis, record.path, evidence.from, evidence.to),
    source: utf8Decode(saved.bytes),
    revision: saved.revision,
    savedBody: rewrittenBody(record, evidence, record.savedBody),
    body: rewrittenBody(record, evidence),
    candidate: undefined,
  })
  const retained = (path: VaultRelPath) => handles.get(keyFor(remote, options.branch, path))
  const reconcile = async (evidence = readEvidence(), complete = true): Promise<NoteMoveResult> => {
    if (!evidence || !options.storage.entries) throw new Error('Relocation recovery unavailable')
    if (evidence.settled) return finish(evidence, undefined, complete)
    const entries = await options.storage.entries()
    if (entries.some((entry) => entry.path === evidence.from)) {
      if (!entries.some((entry) => entry.path === evidence.to)) {
        let unchanged = true
        for (const note of evidence.notes) {
          const saved = await options.storage.read(vaultRelPath(note.record.path))
          if (
            utf8Decode(saved.bytes) !== note.record.source ||
            saved.revision !== note.record.revision
          )
            unchanged = false
        }
        if (unchanged) options.settings.remove(moveKey)
      }
      throw new Error('Relocation has not been proven; original draft retained')
    }
    const witnessed: Array<{ record: DraftRecord; saved: Stored }> = []
    for (const note of evidence.notes) {
      const path = vaultRelPath(note.record.path === evidence.from ? evidence.to : note.record.path)
      const saved = await options.storage.read(path)
      if (utf8Decode(saved.bytes) !== note.after) {
        if (note.record.path !== evidence.from && note.after === note.record.source) continue
        throw new Error('Relocation postimage changed')
      }
      witnessed.push({ record: note.record, saved })
    }
    let recoveryError: string | undefined
    for (const { record: original, saved } of witnessed) {
      const oldPath = vaultRelPath(original.path)
      const handle = retained(oldPath) ?? retained(saved.path)
      const control = handle && controls.get(handle)
      try {
        let record = control?.snapshot()
        if (!record) {
          const raw =
            options.settings.get(keyFor(remote, options.branch, saved.path)) ??
            options.settings.get(keyFor(remote, options.branch, oldPath))
          if (raw !== undefined) {
            const parsed = JSON.parse(raw) as DraftRecord
            record = parseRecord(raw, remote, options.branch, vaultRelPath(parsed.path))
          } else record = original
        }
        const alreadyAdopted =
          record.path === saved.path &&
          record.source === utf8Decode(saved.bytes) &&
          record.revision === saved.revision &&
          !record.candidate &&
          record.basis === rewrite(original.basis, original.path, evidence.from, evidence.to) &&
          (oldPath !== saved.path || original.source !== utf8Decode(saved.bytes))

        if (!alreadyAdopted) {
          if (
            record.path !== original.path ||
            record.source !== original.source ||
            record.revision !== original.revision ||
            record.candidate
          )
            throw new Error('Retained draft conflicts with relocation recovery')
          record = transform(record, evidence, saved)
          control?.adopt(record)
        }
        options.settings.set(keyFor(remote, options.branch, saved.path), JSON.stringify(record))
      } catch {
        recoveryError = 'Relocation draft bookkeeping failed'
      }
    }
    if (!recoveryError) {
      try {
        options.settings.set(moveKey, JSON.stringify({ ...evidence, settled: true }))
      } catch {
        recoveryError = 'Relocation recovery confirmation failed'
      }
    }
    return finish(evidence, recoveryError, complete)
  }
  const finish = async (
    evidence: Evidence,
    recoveryError?: string,
    complete = true,
  ): Promise<NoteMoveResult> => {
    let metadataError: string | undefined
    if (complete) {
      try {
        options.metadataFor?.().move(evidence.from, evidence.to)
      } catch {
        metadataError = 'Relocation metadata update failed'
      }
    } else metadataError = 'Relocation metadata update pending'
    let draft = retained(evidence.to)
    if (!draft && recoveryError) {
      const source = evidence.notes.find((note) => note.record.path === evidence.from)!
      draft = blockedHandle(source.record.body, source.after, recoveryError, 'durable-draft')
    }
    if (!draft) {
      try {
        draft = await open(evidence.to)
      } catch {
        recoveryError = 'Relocated draft unavailable'
        draft = blockedHandle('', '', recoveryError, 'memory-only')
      }
    }
    if (!controls.has(draft)) recoveryError ??= 'Relocated draft unavailable'
    if (!recoveryError && !metadataError) {
      try {
        const sourceKey = keyFor(remote, options.branch, evidence.from)
        const original = evidence.notes.find((note) => note.record.path === evidence.from)!.record
        if (options.settings.get(sourceKey) === JSON.stringify(original))
          options.settings.remove(sourceKey)
        options.settings.remove(moveKey)
        notify(draft)
      } catch {
        recoveryError = 'Relocation recovery cleanup failed'
      }
    }
    return {
      path: evidence.to,
      draft,
      ...(metadataError ? { metadataError } : {}),
      ...(recoveryError ? { recoveryError } : {}),
    }
  }
  const move = async (fromInput: string, toInput: string): Promise<NoteMoveResult> => {
    if (!options.storage.move || !options.storage.entries)
      throw new Error('Note relocation is unavailable')
    if (readEvidence()) throw new Error('Resolve the pending relocation first')
    const from = vaultRelPath(fromInput),
      to = vaultRelPath(toInput)
    if (
      !publicMarkdown(from) ||
      !publicMarkdown(to) ||
      from.normalize('NFD').toLowerCase() === to.normalize('NFD').toLowerCase()
    )
      throw new Error('Move requires distinct public notes')
    if (retained(to) || options.settings.get(keyFor(remote, options.branch, to)) !== undefined)
      throw new Error('Destination has retained draft recovery')
    const source = retained(from) ?? (await open(from))
    if (controls.get(source)?.snapshot().resolutionMergeId)
      throw new Error('Resolve the retained merge before moving notes')
    const entries = await options.storage.entries()
    const parent = to.split('/').slice(0, -1).join('/')
    if (
      (parent && !entries.some((entry) => entry.path === parent && entry.kind === 'directory')) ||
      entries.some(
        (entry) => entry.path.normalize('NFD').toLowerCase() === to.normalize('NFD').toLowerCase(),
      )
    )
      throw new Error('Move destination is unavailable')
    const selected = new Set<NoteDraftHandle>([source])
    for (const entry of entries) {
      if (entry.kind !== 'file' || !publicMarkdown(entry.path) || entry.path === from) continue
      const raw = options.settings.get(keyFor(remote, options.branch, entry.path))
      let handle = retained(entry.path)
      let record = handle
        ? controls.get(handle)?.snapshot()
        : raw === undefined
          ? undefined
          : parseRecord(raw, remote, options.branch, entry.path)
      if (!record) continue
      if (record.resolutionMergeId) {
        if (!options.inspectMerge) throw new Error('Merge inspection unavailable')
        const active = await options.inspectMerge()
        if (active) throw new Error('Resolve the retained merge before moving notes')
        handle = await open(entry.path)
        record = controls.get(handle)?.snapshot()
        if (!record || record.resolutionMergeId)
          throw new Error('Required draft recovery is blocked')
      }
      const current = markdownBody(record.basis).replace(record.body)
      if (
        rewrite(record.source, entry.path, from, to) !== record.source ||
        rewrite(current, entry.path, from, to) !== current
      ) {
        handle ??= await open(entry.path)
        selected.add(handle)
      }
    }
    for (const handle of selected) {
      const control = controls.get(handle)
      if (!control || !handle.getState().editable)
        throw new Error('Required draft recovery is blocked')
      do {
        await control.flush()
      } while (handle.getState().dirty)
      if (handle.getState().error) throw new Error('Required draft could not be flushed')
    }
    const sourceRecord = controls.get(source)!.snapshot()
    const notes: Evidence['notes'] = []
    for (const entry of entries) {
      if (entry.kind !== 'file' || !publicMarkdown(entry.path)) continue
      const handle = retained(entry.path)
      const raw = options.settings.get(keyFor(remote, options.branch, entry.path))
      let record = handle
        ? controls.get(handle)?.snapshot()
        : raw === undefined
          ? undefined
          : parseRecord(raw, remote, options.branch, entry.path)
      if (entry.path === from) record = sourceRecord
      const stored = await options.storage.read(entry.path)
      const saved = utf8Decode(stored.bytes)
      if (
        entry.path === from &&
        (saved !== sourceRecord.source || stored.revision !== sourceRecord.revision)
      ) {
        controls.get(source)!.stale('Saved note changed')
        throw new Error('Saved note changed')
      }
      const after = rewrite(saved, entry.path, from, to)
      if (record && entry.path !== from && after === saved && record.source !== saved) {
        const bodySource = markdownBody(record.basis).replace(record.body)
        if (
          rewrite(record.source, entry.path, from, to) === record.source &&
          rewrite(bodySource, entry.path, from, to) === bodySource
        )
          continue
      }
      if (entry.path === from || after !== saved || record) {
        if (!record) {
          const opened = await open(entry.path)
          record = controls.get(opened)?.snapshot()
        }
        if (!record || record.candidate || record.source !== saved)
          throw new Error('Required draft changed')
        notes.push({ record, after })
      }
    }
    const evidence: Evidence = { version: 1, remote, branch: options.branch, from, to, notes }
    options.settings.set(moveKey, JSON.stringify(evidence))
    let published: Stored
    try {
      published = await options.storage.move(from, to, sourceRecord.revision)
    } catch (cause) {
      try {
        return await reconcile(evidence)
      } catch {
        throw cause
      }
    }
    try {
      return await reconcile(evidence)
    } catch {
      const control = controls.get(source)!
      const record = control.snapshot()
      if (record.path === from) control.adopt(transform(record, evidence, published))
      for (const note of evidence.notes) {
        if (note.record.path === from) continue
        const handle = retained(vaultRelPath(note.record.path))
        const backlink = handle && controls.get(handle)
        if (handle && backlink && handle.getState().editable)
          handle.change(rewrittenBody(backlink.snapshot(), evidence))
      }
      let metadataError: string | undefined
      try {
        options.metadataFor?.().move(from, to)
      } catch {
        metadataError = 'Relocation metadata update failed'
      }
      return {
        path: to,
        draft: source,
        recoveryError: 'Relocation bookkeeping requires recovery',
        ...(metadataError ? { metadataError } : {}),
      }
    }
  }
  const recoverPending = async () => {
    const evidence = readEvidence()
    if (!evidence || evidence.settled) return
    try {
      const result = await reconcile(evidence, false)
      if (result.recoveryError) throw new Error(result.recoveryError)
    } catch (cause) {
      if (options.settings.get(moveKey) !== undefined) throw cause
    }
  }
  const syncKey = 'holi.mobile.pending-sync.v1:' + JSON.stringify([remote, options.branch])
  const hasPendingDrafts = () => {
    let pending = [...handles.values()].some((handle) => {
      const state = handle.getState()
      return state.dirty || state.saving || state.error !== undefined
    })
    try {
      const prefixForSelection = `${prefix}${encodeURIComponent(remote)}:${encodeURIComponent(options.branch)}:`
      for (const settingKey of options.settings.keys!()) {
        if (!settingKey.startsWith(prefixForSelection)) continue
        const path = vaultRelPath(decodeURIComponent(settingKey.slice(prefixForSelection.length)))
        const raw = options.settings.get(settingKey)
        if (raw === undefined) continue
        const record = parseRecord(raw, remote, options.branch, path)
        if (record.body !== record.savedBody || record.candidate || record.unresolved === true)
          pending = true
      }
    } catch {
      pending = true
    }
    return pending
  }
  const prepareDraftsQueued = async (resolution?: {
    mergeId: string
    conflictPaths: Set<VaultRelPath>
  }) => {
    await options.recoverBeforeCheckpoint?.()
    await recoverPending()
    if (readEvidence()) throw new Error('Relocation recovery is unresolved')
    if (!options.settings.keys) throw new Error('Draft recovery enumeration unavailable')
    const prefixForSelection = `${prefix}${encodeURIComponent(remote)}:${encodeURIComponent(options.branch)}:`
    const paths = new Set<VaultRelPath>(resolution?.conflictPaths)
    for (const settingKey of options.settings.keys()) {
      if (!settingKey.startsWith(prefixForSelection)) continue
      let path: VaultRelPath
      try {
        path = vaultRelPath(decodeURIComponent(settingKey.slice(prefixForSelection.length)))
        if (keyFor(remote, options.branch, path) !== settingKey || !publicMarkdown(path))
          throw new Error('Invalid retained draft key')
      } catch {
        throw new Error('Draft recovery is unresolved')
      }
      if (!resolution) paths.add(path)
    }
    for (const [key, handle] of handles) {
      const path = vaultRelPath(
        controls.get(handle)?.snapshot().path ??
          decodeURIComponent(key.slice(prefixForSelection.length)),
      )
      if (!resolution) paths.add(path)
    }
    for (const path of paths) {
      const key = keyFor(remote, options.branch, path)
      let handle = retained(path)
      if (handle && !controls.has(handle)) {
        handles.delete(key)
        handle = undefined
      }
      const raw = options.settings.get(key)
      let record: DraftRecord | undefined
      if (raw !== undefined) {
        try {
          record = parseRecord(raw, remote, options.branch, path)
        } catch {
          throw new Error('Draft recovery is unresolved')
        }
      }
      const hasIntent =
        !!record &&
        (record.body !== record.savedBody || !!record.candidate || record.unresolved === true)
      if (
        !resolution &&
        !hasIntent &&
        !handle?.getState().dirty &&
        !handle?.getState().saving &&
        !handle?.getState().error
      )
        continue
      if (resolution && handle?.getState().durability === 'memory-only')
        throw new Error('Required draft recovery is blocked')
      const opened = resolution
        ? await openResolutionQueued(resolution.mergeId, path)
        : (handle ?? (await open(path)))
      if (!controls.has(opened) || !opened.getState().editable)
        throw new Error('Required draft recovery is blocked')
      do {
        await controls.get(opened)!.flush()
      } while (opened.getState().dirty)
      if (opened.getState().error || opened.getState().saving || opened.getState().dirty)
        throw new Error('Required draft could not be published')
    }
    for (const handle of handles.values()) {
      const state = handle.getState()
      if (
        state.error ||
        !state.editable ||
        state.relocationPending ||
        state.durability === 'memory-only'
      )
        throw new Error('Required draft recovery is blocked')
    }
  }
  const checkpointQueued = async (captured: WorkingCopyCommitMetadata) => {
    await prepareDraftsQueued()
    const commit = await options.commitWorkingCopy!(captured)
    return { commit, pending: hasPendingDrafts() }
  }
  const checkpoint = async (input: WorkingCopyCommitMetadata) => {
    const metadata = {
      message: input?.message,
      author: { name: input?.author?.name, email: input?.author?.email },
    }
    if (!options.commitWorkingCopy || !validWorkingCopyCommitMetadata(metadata))
      throw new Error('Invalid checkpoint request')
    const captured = {
      message: metadata.message,
      author: { name: metadata.author.name, email: metadata.author.email },
    }
    return enqueue(() => checkpointQueued(captured))
  }

  const publish = async (input: WorkingCopyCommitMetadata, operation: AcquisitionOptions = {}) => {
    const { signal } = operation
    throwIfAcquisitionCancelled(signal)
    const metadata = {
      message: input?.message,
      author: { name: input?.author?.name, email: input?.author?.email },
    }
    if (
      !options.publishWorkingCopy ||
      !options.commitWorkingCopy ||
      !validWorkingCopyCommitMetadata(metadata)
    )
      throw new Error('Invalid publication request')
    const captured = {
      message: metadata.message,
      author: { name: metadata.author.name, email: metadata.author.email },
    }
    return enqueue(async () => {
      throwIfAcquisitionCancelled(signal)
      const checkpoint = await checkpointQueued(captured)
      throwIfAcquisitionCancelled(signal)
      await options.publishWorkingCopy!(captured, { signal })
      return { checkpoint, pending: hasPendingDrafts() }
    })
  }

  const sync = async (input: WorkingCopyCommitMetadata, operation: AcquisitionOptions = {}) => {
    const signal = operation?.signal
    throwIfAcquisitionCancelled(signal)
    const metadata = {
      message: input?.message,
      author: { name: input?.author?.name, email: input?.author?.email },
    }
    if (
      !options.fetchWorkingCopy ||
      !options.integrateFetched ||
      !options.publishWorkingCopy ||
      !options.commitWorkingCopy ||
      !options.workingCopyStatus ||
      !validWorkingCopyCommitMetadata(metadata)
    )
      throw new Error('Invalid sync request')
    const captured = {
      message: metadata.message,
      author: { name: metadata.author.name, email: metadata.author.email },
    }
    return enqueue(async () => {
      throwIfAcquisitionCancelled(signal)
      options.settings.set(syncKey, 'pending')
      let checkpoint: Awaited<ReturnType<typeof checkpointQueued>>
      try {
        checkpoint = await checkpointQueued(captured)
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error('Local checkpoint failed'), {
          syncFailure: classifySyncFailure(error),
        })
      }
      throwIfAcquisitionCancelled(signal)
      try {
        await options.fetchWorkingCopy!({ signal })
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error('Fetch failed'), {
          syncFailure: classifySyncFailure(error),
        })
      }
      throwIfAcquisitionCancelled(signal)
      let merge: WorkingCopyStatus['merge']
      try {
        merge = await options.integrateFetched!(captured)
      } catch (error) {
        const refusal =
          typeof error === 'object' && error !== null && 'refusal' in error
            ? (error as { refusal?: { code?: string } }).refusal
            : undefined
        throw Object.assign(error instanceof Error ? error : new Error('Integration failed'), {
          syncFailure: refusal?.code === 'retained-merge' ? 'conflict' : classifySyncFailure(error),
        })
      }
      if (merge)
        throw Object.assign(new Error('A retained merge is active'), {
          syncFailure: 'conflict',
          refusal: { code: 'retained-merge', message: 'A retained merge is active' },
        })
      throwIfAcquisitionCancelled(signal)
      try {
        await options.publishWorkingCopy!(captured, { signal })
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error('Push failed'), {
          syncFailure: classifySyncFailure(error),
        })
      }
      let status: WorkingCopyStatus
      try {
        status = await options.workingCopyStatus!()
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error('Status unavailable'), {
          syncFailure: 'local',
        })
      }
      options.settings.remove(syncKey)
      const pending = hasPendingDrafts() || status.changes.length > 0 || status.merge !== null
      return { checkpoint, pending }
    })
  }

  const integrateFetched = async (input: WorkingCopyCommitMetadata) => {
    const metadata = {
      message: input?.message,
      author: { name: input?.author?.name, email: input?.author?.email },
    }
    if (
      !options.integrateFetched ||
      !options.commitWorkingCopy ||
      !validWorkingCopyCommitMetadata(metadata)
    )
      throw new Error('Invalid integration request')
    const captured = {
      message: metadata.message,
      author: { name: metadata.author.name, email: metadata.author.email },
    }
    return enqueue(async () => {
      const checkpoint = await checkpointQueued(captured)
      const merge = await options.integrateFetched!(captured)
      return { checkpoint, merge, pending: hasPendingDrafts() }
    })
  }
  const fetchAndIntegrate = async (
    input: WorkingCopyCommitMetadata,
    operation: AcquisitionOptions = {},
  ) => {
    const { signal } = operation
    throwIfAcquisitionCancelled(signal)
    const metadata = {
      message: input?.message,
      author: { name: input?.author?.name, email: input?.author?.email },
    }
    if (
      !options.fetchWorkingCopy ||
      !options.integrateFetched ||
      !options.commitWorkingCopy ||
      !validWorkingCopyCommitMetadata(metadata)
    )
      throw new Error('Invalid integration request')
    const captured = {
      message: metadata.message,
      author: { name: metadata.author.name, email: metadata.author.email },
    }
    return enqueue(async () => {
      throwIfAcquisitionCancelled(signal)
      const checkpoint = await checkpointQueued(captured)
      throwIfAcquisitionCancelled(signal)
      await options.fetchWorkingCopy!({ signal })
      throwIfAcquisitionCancelled(signal)
      const merge = await options.integrateFetched!(captured)
      return { checkpoint, merge, pending: hasPendingDrafts() }
    })
  }
  const workingCopyStatus = () =>
    enqueue(async () => {
      if (!options.workingCopyStatus) throw new Error('Working-copy status unavailable')
      await recoverPending()
      return options.workingCopyStatus()
    })
  const inspectMerge = () =>
    enqueue(async () => {
      if (!options.inspectMerge) throw new Error('Merge inspection unavailable')
      return options.inspectMerge()
    })
  const readResolutionSource = async (mergeId: string, pathInput: string) => {
    if (!options.inspectMerge || !options.readMergeSide)
      throw new Error('Merge resolution is unavailable')
    const path = vaultRelPath(pathInput)
    if (!publicMarkdown(path)) throw new Error(`Not a public Markdown note: ${path}`)
    const merge = await options.inspectMerge()
    if (!merge || merge.id !== mergeId) throw new Error('Retained merge identity changed')
    const conflict = merge.conflicts.find((item) => item.ours?.path === path)
    if (
      !conflict ||
      !conflict.base ||
      !conflict.ours ||
      !conflict.theirs ||
      [conflict.base, conflict.ours, conflict.theirs].some(
        (stage) => stage.path !== path || stage.mode !== 0o100644,
      )
    )
      throw new Error('Resolution requires same-path regular text stages')
    let ours: string | undefined
    for (const side of ['base', 'ours', 'theirs'] as const) {
      const stage = await options.readMergeSide(mergeId, path, side)
      if (!stage.present || stage.mode !== 0o100644 || stage.oid !== conflict[side]!.oid)
        throw new Error('Resolution requires present regular text stages')
      if (stage.bytes.includes(0)) throw new Error('Binary merge resolution is unavailable')
      const decoded = utf8Decode(stage.bytes)
      if (side === 'ours') ours = decoded
    }
    const saved = await options.storage.read(path)
    let source: string
    try {
      if (saved.bytes.some((byte) => byte === 0)) throw new Error()
      source = utf8Decode(saved.bytes)
    } catch {
      throw new Error('Binary merge resolution is unavailable')
    }
    const key = keyFor(remote, options.branch, path)
    const raw = options.settings.get(key)
    const record = raw === undefined ? undefined : parseRecord(raw, remote, options.branch, path)
    const verifiedBodyPublication =
      record !== undefined &&
      !record.resolutionMergeId &&
      !record.candidate &&
      record.source === source &&
      record.revision === saved.revision &&
      record.basis === ours &&
      markdownBody(record.basis).replace(record.savedBody) === source
    if (
      record?.resolutionMergeId === mergeId
        ? source !== record.source && source !== record.candidate?.source
        : source !== ours && !verifiedBodyPublication
    )
      throw new Error('Working source no longer matches ours')
    const latest = await options.inspectMerge()
    if (!latest || latest.id !== mergeId) throw new Error('Retained merge identity changed')
    return saved
  }
  const openResolutionQueued = async (mergeId: string, path: VaultRelPath) => {
    const saved = await readResolutionSource(mergeId, path)
    return open(path, mergeId, saved)
  }
  const openResolution = (mergeId: string, pathInput: string) =>
    enqueue(async () => {
      await recoverPending()
      const path = vaultRelPath(pathInput)
      await checkResolutionConflicts(mergeId, path)
      return openResolutionQueued(mergeId, path)
    })
  const checkResolutionConflicts = async (mergeId: string, selected?: VaultRelPath) => {
    if (!options.inspectMerge) throw new Error('Merge resolution preparation is unavailable')
    const merge = await options.inspectMerge()
    if (!merge || merge.id !== mergeId) throw new Error('Retained merge identity changed')
    const conflictPaths = new Set(
      merge.conflicts.map((conflict) => {
        if (!conflict.ours)
          throw new Error(
            `Cannot edit this merge: conflict without an existing note (${conflict.theirs?.path ?? 'unknown path'})`,
          )
        return vaultRelPath(conflict.ours.path)
      }),
    )
    for (const path of conflictPaths) {
      if (path === selected) continue
      try {
        await readResolutionSource(mergeId, path)
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'unsupported conflict'
        throw new Error(
          `Cannot edit this merge. ${path}: ${detail}. You can still inspect or abort.`,
        )
      }
    }
    return conflictPaths
  }
  const prepareResolutionQueued = async (mergeId: string) => {
    const conflictPaths = await checkResolutionConflicts(mergeId)
    await prepareDraftsQueued({ mergeId, conflictPaths })
    const latest = await options.inspectMerge?.()
    if (!latest || latest.id !== mergeId) throw new Error('Retained merge identity changed')
    for (const path of conflictPaths) {
      const state = retained(path)?.getState()
      if (
        !state ||
        state.dirty ||
        state.saving ||
        state.error ||
        !state.editable ||
        state.durability !== 'saved-file'
      )
        throw new Error('Resolution changed during preparation')
    }
    return { merge: latest, prepared: [...conflictPaths] }
  }
  const prepareResolution = (mergeId: string) =>
    enqueue(async () => {
      const { prepared } = await prepareResolutionQueued(mergeId)
      return { mergeId, prepared }
    })
  const readMergeSide = (mergeId: string, path: string, side: RetainedMergeSide) =>
    enqueue(async () => {
      if (!options.readMergeSide) throw new Error('Merge side reading unavailable')
      return options.readMergeSide(mergeId, path, side)
    })
  const readMergeResult = (mergeId: string, pathInput: string) =>
    enqueue(async () => {
      if (!options.inspectMerge) throw new Error('Merge inspection unavailable')
      const path = vaultRelPath(pathInput)
      const merge = await options.inspectMerge()
      if (!merge || merge.id !== mergeId) throw new Error('Retained merge identity changed')
      const conflict = merge.conflicts.find((item) =>
        [item.base, item.ours, item.theirs].some((stage) => stage?.path === path),
      )
      if (!conflict) throw new Error('Path is not part of this retained merge')
      const entries = await options.captureMergeResult?.(mergeId)
      if (!entries) throw new Error('Merge result unavailable')
      if (!Object.hasOwn(entries, path)) return { kind: 'missing' as const }
      const stored = await options.storage.read(path)
      if (stored.bytes.includes(0)) return { kind: 'binary' as const }
      try {
        return { kind: 'text' as const, text: utf8Decode(stored.bytes) }
      } catch (error) {
        if (error instanceof URIError) return { kind: 'binary' as const }
        throw error
      }
    })
  const copyInventory = (entries: MergeResultEntries): MergeResultEntries =>
    Object.fromEntries(
      Object.entries(entries).map(([path, entry]) => [path, { oid: entry.oid, mode: entry.mode }]),
    )
  const inventoryJSON = (entries: MergeResultEntries) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(entries).sort(([left], [right]) => left.localeCompare(right)),
      ),
    )
  const inspectionJSON = (merge: RetainedMergeInspection) =>
    JSON.stringify({
      id: merge.id,
      nativeId: merge.nativeId,
      headOID: merge.headOID,
      incomingOID: merge.incomingOID,
      baseOID: merge.baseOID,
      oursEntries: inventoryJSON(merge.oursEntries),
      theirsEntries: inventoryJSON(merge.theirsEntries),
      cleanEntries: inventoryJSON(merge.cleanEntries),
      acknowledgmentId: merge.acknowledgmentId,
    })
  const reviewedInventories = new WeakMap<object, { version: number; inspection: string }>()
  const reviewMerge = (mergeId: string) => {
    const version = editVersion
    return enqueue(async () => {
      if (!options.captureMergeResult) throw new Error('Merge review unavailable')
      const { merge } = await prepareResolutionQueued(mergeId)
      const entries = await options.captureMergeResult(mergeId)
      if (version !== editVersion || hasPendingDrafts())
        throw new Error('Merge review changed; review again')
      const paths = new Set([
        ...Object.keys(merge.oursEntries),
        ...Object.keys(merge.theirsEntries),
        ...Object.keys(merge.cleanEntries),
      ])
      const omissions = [...paths].filter((path) => !Object.hasOwn(entries, path)).sort()
      const frozenEntries = Object.freeze(
        Object.fromEntries(
          Object.entries(entries).map(([path, entry]) => [path, Object.freeze({ ...entry })]),
        ),
      )
      const review = Object.freeze({
        mergeId,
        entries: frozenEntries,
        omissions: Object.freeze(omissions),
      })
      reviewedInventories.set(review, {
        version,
        inspection: inspectionJSON(merge),
      })
      return review
    })
  }
  const acknowledgeReviewedMerge = (review: {
    mergeId: string
    entries: MergeResultEntries
    omissions?: readonly string[]
  }) => {
    return enqueue(async () => {
      if (!options.acknowledgeMerge || !options.inspectMerge)
        throw new Error('Merge acknowledgment unavailable')
      const storedReview = reviewedInventories.get(review)
      if (!storedReview || storedReview.version !== editVersion)
        throw new Error('Merge review changed; review again')
      const merge = await options.inspectMerge()
      if (
        !merge ||
        merge.id !== review.mergeId ||
        inspectionJSON(merge) !== storedReview.inspection
      )
        throw new Error('Retained merge identity changed')
      if (storedReview.version !== editVersion || hasPendingDrafts())
        throw new Error('Merge review changed; review again')
      const receipt = await options.acknowledgeMerge(review.mergeId, copyInventory(review.entries))
      const current = await options.inspectMerge()
      if (
        !current ||
        current.id !== review.mergeId ||
        !current.acknowledged ||
        current.acknowledgmentId !== receipt.acknowledgmentId ||
        !current.acknowledgedEntries ||
        inventoryJSON(current.acknowledgedEntries) !== inventoryJSON(review.entries) ||
        storedReview.version !== editVersion
      )
        throw new Error('Native acknowledgment no longer matches the review')
      return { ...receipt }
    })
  }
  const retireSettledResolution = (mergeId: string) => {
    for (const [key, handle] of handles) {
      const control = controls.get(handle)
      const record = control?.snapshot()
      if (!control || record?.resolutionMergeId !== mergeId) continue
      control.retire()
      try {
        const source = record.source
        const prior = record.priorBody
        const reuse = prior && markdownBody(prior.basis).replace(prior.body) === source
        const body = reuse ? prior.body : markdownBody(source).text
        const recovered = [
          ...(record.recovered ?? []),
          ...(record.body !== record.savedBody || record.candidate ? [record.body] : []),
        ]
        options.settings.set(
          key,
          JSON.stringify({
            version: 3,
            remote,
            branch: options.branch,
            path: record.path,
            basis: reuse ? prior.basis : source,
            source,
            revision: record.revision,
            savedBody: body,
            body,
            ...(recovered.length ? { recovered } : {}),
          } satisfies DraftRecord),
        )
        handles.delete(key)
      } catch {
        control.memoryOnly()
      }
    }
  }
  const completeMerge = (
    mergeId: string,
    acknowledgmentId: string,
    metadata: WorkingCopyCommitMetadata,
  ) => {
    const captured = {
      message: metadata?.message,
      author: { name: metadata?.author?.name, email: metadata?.author?.email },
    }
    const version = editVersion
    return enqueue(async () => {
      if (!options.completeMerge || !options.inspectMerge)
        throw new Error('Merge completion unavailable')
      if (!validWorkingCopyCommitMetadata(captured))
        throw new Error('Invalid merge completion request')
      const merge = await options.inspectMerge()
      if (
        !merge ||
        merge.id !== mergeId ||
        !merge.acknowledged ||
        merge.acknowledgmentId !== acknowledgmentId ||
        !merge.acknowledgedEntries ||
        version !== editVersion ||
        hasPendingDrafts()
      )
        throw new Error('Merge acknowledgment or draft state changed')
      const result = await options.completeMerge(mergeId, acknowledgmentId, {
        message: captured.message,
        author: { name: captured.author.name, email: captured.author.email },
      })
      retireSettledResolution(mergeId)
      return result
    })
  }
  const abortMerge = (mergeId: string) =>
    enqueue(async () => {
      if (!options.abortMerge) throw new Error('Merge abort unavailable')
      await options.abortMerge(mergeId)
      retireSettledResolution(mergeId)
    })

  return {
    hasPendingDrafts: () => hasPendingDrafts() || options.settings.get(syncKey) !== undefined,
    workingCopyStatus,
    inspectMerge,
    readMergeSide,
    readMergeResult,
    reviewMerge,
    acknowledgeReviewedMerge,
    completeMerge,
    abortMerge,
    openResolution,
    prepareResolution,
    checkpoint,
    publish,
    integrateFetched,
    fetchAndIntegrate,
    sync,
    async open(path: string): Promise<NoteDraftHandle> {
      const safe = vaultRelPath(path)
      if (!publicMarkdown(safe)) throw new Error(`Not a public Markdown note: ${safe}`)
      const waiting = requests.get(safe)
      if (waiting) return waiting
      try {
        if (options.settings.get(moveKey) === undefined && !relocationRequests) {
          const handle = retained(safe)
          const state = handle?.getState()
          if (
            handle &&
            !controls.get(handle)?.snapshot().resolutionMergeId &&
            state &&
            (state.dirty || state.saving || state.error)
          )
            return Promise.resolve(handle)
        }
      } catch {
        return Promise.resolve(blockedHandle('', '', 'Draft recovery unavailable', 'memory-only'))
      }
      const task = enqueue(async () => {
        await recoverPending()
        return open(safe)
      })
      requests.set(safe, task)
      void task.finally(() => requests.delete(safe)).catch(() => {})
      return task
    },
    move(from: string, to: string) {
      relocationRequests++
      return enqueue(() => move(from, to)).finally(() => relocationRequests--)
    },
    retryMoveRecovery(path: string) {
      relocationRequests++
      return enqueue(async () => {
        const safe = vaultRelPath(path)
        const evidence = readEvidence()
        if (!evidence || (safe !== evidence.from && safe !== evidence.to))
          throw new Error('No relocation recovery for this note')
        return reconcile(evidence)
      }).finally(() => relocationRequests--)
    },
    async flushAll() {
      await Promise.all(
        [...handles.values()]
          .filter((handle) => !handle.getState().error && handle.getState().editable)
          .map((handle) => handle.flush().catch(() => {})),
      )
    },
  }
}

function blockedHandle(
  body: string,
  source: string,
  error: string,
  durability: NoteDraftState['durability'],
): NoteDraftHandle {
  return {
    subscribe(listener) {
      listener({
        currentLFBody: body,
        savedSource: source,
        dirty: true,
        saving: false,
        durability,
        error,
        editable: false,
      })
      return () => {}
    },
    getState: () => ({
      currentLFBody: body,
      savedSource: source,
      dirty: true,
      saving: false,
      durability,
      error,
      editable: false,
    }),
    change: () => {
      throw new Error('Draft recovery is blocked')
    },
    flush: async () => {
      throw new Error('Draft recovery is blocked')
    },
    retry: async () => {
      throw new Error('Draft recovery is blocked')
    },
  }
}

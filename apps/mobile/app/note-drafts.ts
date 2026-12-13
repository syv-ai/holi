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
}
type Stored = { path: VaultRelPath; bytes: Uint8Array; revision: string }
type Storage = {
  read(path: VaultRelPath): Promise<Stored>
  save(path: VaultRelPath, bytes: Uint8Array, revision: string): Promise<Stored>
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
}
export type NoteDraftHandle = {
  getState(): NoteDraftState
  subscribe(listener: (state: NoteDraftState) => void): () => void
  change(body: string): void
  flush(): Promise<void>
  retry(): Promise<void>
  reloadSaved?(): Promise<void>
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
  ]
  if (
    Object.keys(value).some((field) => !fields.includes(field)) ||
    fields.some((field) => !['candidate', 'recovered'].includes(field) && !(field in value))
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
    record.body.includes('\r')
  )
    throw new Error('Invalid draft record')
  if (
    record.recovered !== undefined &&
    (!Array.isArray(record.recovered) ||
      record.recovered.some((body) => typeof body !== 'string' || body.includes('\r')))
  )
    throw new Error('Invalid draft record')
  const projection = markdownBody(record.basis)
  if (record.savedBody.includes('\r') || projection.replace(record.savedBody) !== record.source)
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
      projection.replace(c.body) !== c.source
    )
      throw new Error('Invalid draft record')
  }
  return record as DraftRecord
}

export function createNoteDrafts(options: {
  remote: string
  branch: string
  storage: Storage
  settings: Settings
}) {
  if (!isRemote(options.remote)) throw new Error('Invalid vault identity')
  if (!isValidWorkingCopyBranch(options.branch)) throw new Error('Invalid branch')
  const remote = options.remote.toLowerCase()
  const handles = new Map<string, NoteDraftHandle>()
  const openings = new Map<string, Promise<NoteDraftHandle>>()
  const listeners = new Map<NoteDraftHandle, Set<(state: NoteDraftState) => void>>()
  const notify = (handle: NoteDraftHandle) => {
    const state = handle.getState()
    for (const listener of listeners.get(handle) ?? []) listener(state)
  }
  return {
    async open(pathInput: string): Promise<NoteDraftHandle> {
      const path = vaultRelPath(pathInput)
      if (!publicMarkdown(path)) throw new Error(`Not a public Markdown note: ${path}`)
      const key = keyFor(remote, options.branch, path)
      const existing = handles.get(key)
      if (existing) {
        const state = existing.getState()
        if (state.dirty || state.saving || state.error) return existing
        handles.delete(key)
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
        let saved: Stored
        try {
          saved = await options.storage.read(path)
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
          (existing.getState().dirty || existing.getState().saving || existing.getState().error)
        ) {
          handles.set(key, existing)
          return existing
        }
        const source = utf8Decode(saved.bytes)
        let projection: ReturnType<typeof markdownBody>
        try {
          projection = markdownBody(record?.basis ?? source)
        } catch {
          return blockedHandle(
            record?.body ?? '',
            source,
            'Draft recovery unavailable',
            'memory-only',
          )
        }
        let staleSource = false
        let recovered = record?.recovered ?? []
        if (record) {
          const intent = record.body !== record.savedBody || !!record.candidate
          if (!intent) {
            if (source !== record.source || saved.revision !== record.revision) record = undefined
          } else if (record.candidate && source === record.candidate.source) {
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
            projection = markdownBody(source)
          } catch {
            return blockedHandle('', source, 'Note content is unavailable', 'memory-only')
          }
        }
        let basis = record?.basis ?? source
        let revision = record?.revision ?? saved.revision
        let savedSource = record?.source ?? source
        let savedBody = record?.savedBody ?? projection.text
        let currentBody = record?.body ?? projection.text
        let candidate = record?.candidate
        let error: string | undefined = staleSource
          ? 'Saved note changed; draft was not replayed'
          : undefined
        let dirty = currentBody !== savedBody || !!candidate
        let saving = false
        let durability: NoteDraftState['durability'] = dirty ? 'durable-draft' : 'saved-file'
        let writeFailed = false
        let automaticBlocked = false
        let stale = staleSource
        let generation = 0
        let serial: Promise<void> = Promise.resolve()
        let timer: ReturnType<typeof setTimeout> | undefined
        const schedule = (delay = 500) => {
          if (timer) clearTimeout(timer)
          timer = setTimeout(() => {
            timer = undefined
            if (!automaticBlocked) void flush(true).catch(() => {})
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
          } satisfies DraftRecord)
        const persist = () => {
          const next = serialize()
          try {
            options.settings.set(key, next)
            writeFailed = false
            durability = dirty || candidate ? 'durable-draft' : 'saved-file'
            if (!automaticBlocked) error = undefined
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
            listener(state())
            return () => {
              subscriptions?.delete(listener)
              if (!subscriptions?.size) listeners.delete(handle)
            }
          },
          getState: () => {
            const current = handles.get(key)
            return current && current !== handle ? current.getState() : state()
          },
          change(body) {
            const current = handles.get(key)
            if (current && current !== handle) return current.change(body)
            if (stale) throw new Error('Saved note changed')
            if (body === currentBody && !writeFailed) return
            if (body.includes('\r'))
              throw new Error('Native Markdown body must use LF line endings')
            generation++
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
            const current = handles.get(key)
            if (current && current !== handle)
              return (
                current.reloadSaved?.() ?? Promise.reject(new Error('Draft recovery is blocked'))
              )
            const task = serial.then(async () => {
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
            serial = task.catch(() => {})
            return task
          },
          retry() {
            automaticBlocked = false
            error = undefined
            notify(handle)
            return handle.flush()
          },
          flush() {
            return flush()
          },
        }
        const flush = (automatic = false): Promise<void> => {
          const currentHandle = handles.get(key)
          if (currentHandle && currentHandle !== handle) return currentHandle.flush()
          if (timer) {
            clearTimeout(timer)
            timer = undefined
          }
          const task = serial.then(async () => {
            if (automatic && automaticBlocked) return
            if (writeFailed && !persist()) {
              notify(handle)
              throw new Error('Draft persistence failed')
            }
            if (!dirty && !candidate) return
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
                  persist()
                } else if (currentSource !== savedSource || current.revision !== revision) {
                  throw new Error('Saved note changed')
                }
              } else if (currentSource !== savedSource || current.revision !== revision) {
                throw new Error('Saved note changed')
              }
              if (!dirty) return
              const body = currentBody
              const captured = generation
              const target = markdownBody(basis).replace(body)
              candidate = { source: target, body, revision }
              if (!persist()) {
                candidate = undefined
                throw new Error('Draft persistence failed')
              }
              current = await options.storage.read(path)
              currentSource = utf8Decode(current.bytes)
              if (candidate && currentSource !== savedSource) throw new Error('Saved note changed')
              const published = await options.storage.save(path, utf8Encode(target), revision)
              const publishedSource = utf8Decode(published.bytes)
              savedSource = publishedSource
              revision = published.revision
              savedBody = body
              candidate = undefined
              dirty = currentBody !== savedBody
              persist()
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
        handles.set(key, handle)
        if (dirty && !error) schedule()
        return handle
      })()
      openings.set(key, openingTask)
      try {
        return await openingTask
      } finally {
        openings.delete(key)
      }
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

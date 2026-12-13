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
}
export type NoteDraftHandle = {
  getState(): NoteDraftState
  change(body: string): void
  flush(): Promise<void>
}
type DraftRecord = {
  version: 2
  remote: string
  branch: string
  path: string
  basis: string
  source: string
  revision: string
  body: string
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
  const fields = ['version', 'remote', 'branch', 'path', 'basis', 'source', 'revision', 'body']
  if (Object.keys(value).length !== fields.length || fields.some((field) => !(field in value)))
    throw new Error('Invalid draft record')
  if (
    record.version !== 2 ||
    record.remote !== remote ||
    record.branch !== branch ||
    record.path !== path ||
    typeof record.basis !== 'string' ||
    typeof record.source !== 'string' ||
    typeof record.revision !== 'string' ||
    !record.revision ||
    typeof record.body !== 'string' ||
    record.body.includes('\r')
  )
    throw new Error('Invalid draft record')
  markdownBody(record.basis)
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
  const handles = new Map<string, Promise<NoteDraftHandle>>()
  return {
    async open(pathInput: string): Promise<NoteDraftHandle> {
      const path = vaultRelPath(pathInput)
      if (!publicMarkdown(path)) throw new Error(`Not a public Markdown note: ${path}`)
      const key = keyFor(options.remote, options.branch, path)
      const existing = handles.get(key)
      if (existing) return existing
      const opening = (async () => {
        const raw = options.settings.get(key)
        const saved = await options.storage.read(path)
        const source = utf8Decode(saved.bytes)
        const projection = markdownBody(source)
        let record: DraftRecord | undefined
        if (raw !== undefined) {
          try {
            record = parseRecord(raw, options.remote, options.branch, path)
          } catch {
            return blockedHandle(projection.text, source, raw, 'Draft recovery unavailable')
          }
        }
        if (record && (record.source !== source || record.revision !== saved.revision)) {
          const projected = markdownBody(record.basis).replace(record.body)
          if (projected === source) {
            record = { ...record, source, revision: saved.revision }
          } else {
            return blockedHandle(
              record.body,
              source,
              raw!,
              'Saved note changed; draft was not replayed',
            )
          }
        }
        let state: NoteDraftState = {
          currentLFBody: record?.body ?? projection.text,
          savedSource: source,
          dirty: !!record && record.body !== markdownBody(record.basis).text,
          saving: false,
          durability: record ? 'durable-draft' : 'saved-file',
        }
        const basis = record?.basis ?? source
        let revision = saved.revision
        let generation = 0
        let ackRaw = raw
        let poisoned = false
        let serial: Promise<void> = Promise.resolve()
        const persist = (body: string) => {
          if (body === markdownBody(basis).text && !state.saving) {
            state = { ...state, durability: ackRaw === undefined ? 'saved-file' : 'durable-draft' }
            return
          }
          if (poisoned) {
            state = { ...state, durability: 'memory-only', error: 'Draft persistence unavailable' }
            return
          }
          const next: DraftRecord = {
            version: 2,
            remote: options.remote,
            branch: options.branch,
            path,
            basis,
            source: state.savedSource,
            revision,
            body,
          }
          try {
            options.settings.set(key, JSON.stringify(next))
            ackRaw = JSON.stringify(next)
            state = { ...state, durability: 'durable-draft', error: undefined }
          } catch {
            try {
              if (ackRaw === undefined) options.settings.remove(key)
              else options.settings.set(key, ackRaw)
              state = { ...state, durability: 'memory-only', error: 'Draft persistence failed' }
            } catch {
              poisoned = true
              state = {
                ...state,
                durability: 'memory-only',
                error: 'Draft persistence unavailable',
              }
            }
          }
        }
        const handle: NoteDraftHandle = {
          getState: () => ({ ...state }),
          change(body) {
            if (body.includes('\r'))
              throw new Error('Native Markdown body must use LF line endings')
            generation++
            state = {
              ...state,
              currentLFBody: body,
              dirty: body !== markdownBody(basis).text,
            }
            persist(body)
          },
          flush() {
            const task = serial.then(async () => {
              if (!state.dirty) return
              const body = state.currentLFBody
              const startingRevision = revision
              const captured = generation
              state = { ...state, saving: true }
              try {
                const current = await options.storage.read(path)
                if (current.revision !== startingRevision) throw new Error('Saved note changed')
                const bytes = utf8Encode(markdownBody(basis).replace(body))
                const published = await options.storage.save(path, bytes, startingRevision)
                const publishedSource = utf8Decode(published.bytes)
                state = { ...state, savedSource: publishedSource }
                revision = published.revision
                if (generation === captured) {
                  state = {
                    ...state,
                    dirty: false,
                    durability: 'durable-draft',
                    error: undefined,
                  }
                  persist(body)
                } else {
                  state = {
                    ...state,
                    dirty: state.currentLFBody !== body,
                  }
                  persist(state.currentLFBody)
                }
              } catch (error) {
                state = {
                  ...state,
                  error: error instanceof Error ? error.message : 'Note save failed',
                }
                throw error
              } finally {
                state = { ...state, saving: false }
              }
            })
            serial = task.catch(() => {})
            return task
          },
        }
        return handle
      })()
      handles.set(key, opening)
      try {
        return await opening
      } catch (error) {
        handles.delete(key)
        throw error
      }
    },
  }
}

function blockedHandle(body: string, source: string, raw: string, error: string): NoteDraftHandle {
  return {
    getState: () => ({
      currentLFBody: body,
      savedSource: source,
      dirty: true,
      saving: false,
      durability: 'durable-draft',
      error,
    }),
    change: () => {
      throw new Error('Draft recovery is blocked')
    },
    flush: async () => {
      void raw
      throw new Error('Draft recovery is blocked')
    },
  }
}

import { markdownBody } from '@holi/shared/markdown-body'
import { isRemote, vaultRelPath, type VaultRelPath } from '@holi/shared/mobile-path-safety'
import { utf8Decode, utf8Encode } from './utf8'

type Settings = { get(key: string): string | undefined; set(key: string, value: string): void }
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
  version: 1
  remote: string
  branch: string
  path: string
  source: string
  revision: string
  body: string
}

const keyFor = (remote: string, branch: string, path: VaultRelPath) =>
  `holi.mobile.note-draft.v1:${encodeURIComponent(remote)}:${encodeURIComponent(branch)}:${encodeURIComponent(path)}`

export function createNoteDrafts(options: {
  remote: string
  branch: string
  storage: Storage
  settings: Settings
}) {
  if (!isRemote(options.remote)) throw new Error('Invalid vault identity')
  const handles = new Map<string, NoteDraftHandle>()
  return {
    async open(pathInput: string): Promise<NoteDraftHandle> {
      const path = vaultRelPath(pathInput)
      const key = keyFor(options.remote, options.branch, path)
      const existing = handles.get(key)
      if (existing) return existing
      const saved = await options.storage.read(path)
      const source = utf8Decode(saved.bytes)
      const projection = markdownBody(source)
      const rawRecord = options.settings.get(key)
      let body = projection.text
      let durable = false
      if (rawRecord !== undefined) {
        let record: DraftRecord
        try {
          record = JSON.parse(rawRecord) as DraftRecord
          if (
            record.version !== 1 ||
            record.remote !== options.remote ||
            record.branch !== options.branch ||
            record.path !== path ||
            typeof record.source !== 'string' ||
            typeof record.revision !== 'string' ||
            typeof record.body !== 'string' ||
            record.body.includes('\r')
          )
            throw new Error('Invalid draft record')
        } catch {
          return {
            getState: () => ({
              currentLFBody: projection.text,
              savedSource: source,
              dirty: false,
              saving: false,
              durability: 'memory-only',
              error: 'Draft recovery unavailable',
            }),
            change: () => {
              throw new Error('Draft recovery unavailable')
            },
            flush: async () => {
              throw new Error('Draft recovery unavailable')
            },
          }
        }
        if (record.revision !== saved.revision || record.source !== source) {
          if (record.body === projection.text) options.settings.set(key, '')
          else
            return {
              getState: () => ({
                currentLFBody: record.body,
                savedSource: source,
                dirty: true,
                saving: false,
                durability: 'durable-draft',
                error: 'Saved note changed; draft was not replayed',
              }),
              change: () => {
                throw new Error('Saved note changed; draft retained')
              },
              flush: async () => {
                throw new Error('Saved note changed; draft retained')
              },
            }
        } else {
          body = record.body
          durable = true
        }
      }
      let state: NoteDraftState = {
        currentLFBody: body,
        savedSource: source,
        dirty: body !== projection.text,
        saving: false,
        durability: durable ? 'durable-draft' : 'saved-file',
      }
      let revision = saved.revision
      let serial = Promise.resolve()
      let generation = 0
      const handle: NoteDraftHandle = {
        getState: () => ({ ...state }),
        change(next) {
          if (next.includes('\r')) throw new Error('Native Markdown body must use LF line endings')
          generation++
          state = {
            ...state,
            currentLFBody: next,
            dirty: next !== markdownBody(state.savedSource).text,
            durability:
              next === markdownBody(state.savedSource).text ? 'saved-file' : state.durability,
          }
          if (!state.dirty) return
          const record: DraftRecord = {
            version: 1,
            remote: options.remote,
            branch: options.branch,
            path,
            source: state.savedSource,
            revision,
            body: next,
          }
          try {
            options.settings.set(key, JSON.stringify(record))
            state = { ...state, durability: 'durable-draft', error: undefined }
          } catch {
            state = { ...state, durability: 'memory-only', error: 'Draft persistence failed' }
          }
        },
        flush() {
          const captured = generation
          serial = serial.then(async () => {
            if (!state.dirty) return
            state = { ...state, saving: true }
            try {
              const sourceNow = await options.storage.read(path)
              if (sourceNow.revision !== revision) throw new Error('Saved note changed')
              const nextSource = markdownBody(state.savedSource).replace(state.currentLFBody)
              const published = await options.storage.save(path, utf8Encode(nextSource), revision)
              revision = published.revision
              state = {
                ...state,
                savedSource: utf8Decode(published.bytes),
                dirty: false,
                durability: 'saved-file',
                error: undefined,
              }
              try {
                options.settings.set(key, '')
              } catch {
                state = {
                  ...state,
                  durability: 'durable-draft',
                  error: 'Saved note; draft cleanup failed',
                }
              }
            } catch (error) {
              state = {
                ...state,
                error: error instanceof Error ? error.message : 'Note save failed',
              }
              throw error
            } finally {
              state = { ...state, saving: false }
              if (generation !== captured) state = { ...state, dirty: true }
            }
          })
          return serial
        },
      }
      handles.set(key, handle)
      return handle
    },
  }
}

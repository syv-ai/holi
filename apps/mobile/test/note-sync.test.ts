import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createNoteDrafts } from '../app/note-drafts'
import { createVaultStorage } from '../app/vault-storage'
import { utf8Decode, utf8Encode } from '../app/utf8'
import { nodeFiles } from './native-files-node'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})
const metadata = { message: 'sync notes', author: { name: 'Ada', email: 'ada@example.test' } }
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-note-sync-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const storage = createVaultStorage(nodeFiles, { root, remote: 'holi/notes' })
  await storage.create('a.md', utf8Encode('original'))
  const settings = new Map<string, string>()
  const calls: string[] = []
  let fetch: (options?: { signal?: AbortSignal }) => Promise<void> = async () => {
    calls.push('fetch')
  }
  let integrate: () => Promise<unknown> = async () => {
    calls.push('integrate')
    return null
  }
  let publish: (options?: { signal?: AbortSignal }) => Promise<void> = async () => {
    calls.push('publish')
  }
  let status: () => Promise<{ changes: string[]; merge: null }> = async () => ({
    changes: [],
    merge: null,
  })
  const commit = vi.fn(async () => {
    calls.push('commit')
    return {
      outcome: 'committed' as const,
      branch: 'main',
      treeOID: 'a'.repeat(40),
      parentOID: 'b'.repeat(40),
      commitOID: 'c'.repeat(40),
    }
  })
  const create = () =>
    createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage,
      settings: {
        get: (key) => settings.get(key),
        set: (key, value) => {
          settings.set(key, value)
        },
        remove: (key) => {
          settings.delete(key)
        },
        keys: () => [...settings.keys()],
      },
      commitWorkingCopy: commit,
      fetchWorkingCopy: (options) => fetch(options),
      integrateFetched: async () => integrate(),
      publishWorkingCopy: (_metadata, options) => publish(options),
      workingCopyStatus: () => status(),
    })
  const drafts = create()
  cleanup.push(() => drafts.flushAll())
  return {
    storage,
    settings,
    calls,
    drafts,
    create,
    commit,
    setFetch: (fn: typeof fetch) => {
      fetch = fn
    },
    setIntegrate: (fn: typeof integrate) => {
      integrate = fn
    },
    setPublish: (fn: typeof publish) => {
      publish = fn
    },
    setStatus: (fn: typeof status) => {
      status = fn
    },
  }
}

it('syncs a durable local draft through fetch, integration, and publication', async () => {
  const f = await fixture()
  const draft = await f.drafts.open('a.md')
  draft.change('local contribution')
  const result = await f.drafts.sync(metadata)
  expect(result).toMatchObject({ checkpoint: { pending: false }, pending: false })
  expect(f.calls).toEqual(['commit', 'fetch', 'integrate', 'publish'])
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('local contribution')
})

it('retains a conflicting integration and never publishes over it', async () => {
  const f = await fixture()
  const draft = await f.drafts.open('a.md')
  draft.change('local contribution')
  f.setIntegrate(async () => ({
    id: 'merge',
    headOID: 'local',
    incomingOID: 'peer',
    baseOID: 'base',
  }))
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({
    refusal: { code: 'retained-merge' },
  })
  expect(f.calls).toEqual(['commit', 'fetch', 'integrate'])
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('local contribution')
})

it('retains newer typing while publication is blocked and reports pending', async () => {
  const f = await fixture()
  const draft = await f.drafts.open('a.md')
  draft.change('checkpointed')
  let entered!: () => void
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    entered = resolve
  })
  f.setPublish(async () => {
    entered()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  const syncing = f.drafts.sync(metadata)
  await held
  draft.change('newer typing')
  release()
  await expect(syncing).resolves.toMatchObject({ pending: true })
  expect(draft.getState()).toMatchObject({ currentLFBody: 'newer typing', dirty: true })
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('checkpointed')
})

it('reports pending worktree changes and preserves observer failures after publication', async () => {
  const f = await fixture()
  f.setStatus(async () => ({ changes: ['a.md'], merge: null }))
  await expect(f.drafts.sync(metadata)).resolves.toMatchObject({ pending: true })
  f.setStatus(async () => {
    throw new Error('observer failed')
  })
  await expect(f.drafts.sync(metadata)).rejects.toThrow('observer failed')
})

it('rejects invalid metadata before checkpoint or network effects', async () => {
  const f = await fixture()
  await expect(f.drafts.sync({ message: '', author: { name: '', email: '' } })).rejects.toThrow()
  expect(f.calls).toEqual([])
  expect(f.commit).not.toHaveBeenCalled()
})

it('captures invocation metadata while sync waits in the coordinator queue', async () => {
  const f = await fixture()
  let release!: () => void
  let entered!: () => void
  const held = new Promise<void>((resolve) => {
    entered = resolve
  })
  const first = f.drafts.open('a.md')
  const handle = await first
  handle.change('draft')
  f.setFetch(async () => {
    entered()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  const running = f.drafts.sync(metadata)
  await held
  const input = { message: 'captured', author: { name: 'Before', email: 'before@example.test' } }
  const queued = f.drafts.sync(input)
  input.message = 'changed'
  input.author.name = 'After'
  release()
  await running
  await queued
  expect(f.commit).toHaveBeenLastCalledWith({
    message: 'captured',
    author: { name: 'Before', email: 'before@example.test' },
  })
})

it('waits for a cancelled fetch to drain before queued sync can checkpoint', async () => {
  const f = await fixture()
  const controller = new AbortController()
  let release!: () => void
  let entered!: () => void
  const held = new Promise<void>((resolve) => {
    entered = resolve
  })
  f.setFetch(async () => {
    entered()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  const first = f.drafts.sync(metadata, { signal: controller.signal })
  await held
  controller.abort()
  const draft = await f.drafts.open('a.md')
  draft.change('queued work')
  const next = f.drafts.checkpoint(metadata)
  await Promise.resolve()
  expect(f.commit).toHaveBeenCalledOnce()
  release()
  await expect(first).rejects.toThrow()
  await expect(next).resolves.toMatchObject({ pending: false })
  expect(f.commit).toHaveBeenCalledTimes(2)
})

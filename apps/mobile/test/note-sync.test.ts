import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createNoteDrafts } from '../app/note-drafts'
import { createVaultStorage } from '../app/vault-storage'
import { utf8Decode, utf8Encode } from '../app/utf8'
import { nodeFiles } from './native-files-node'
import { vaultRelPath } from '@holi/shared/mobile-path-safety'
import type {
  AcquisitionOptions,
  RetainedMergeInspection,
  WorkingCopyStatus,
} from '../app/working-copy'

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
  let fetch: (options?: AcquisitionOptions) => Promise<void> = async () => {
    calls.push('fetch')
  }
  let integrate: () => Promise<WorkingCopyStatus['merge']> = async () => {
    calls.push('integrate')
    return null
  }
  let publish: (options?: AcquisitionOptions) => Promise<void> = async () => {
    calls.push('publish')
  }
  let status: () => Promise<WorkingCopyStatus> = async () => ({
    changes: [],
    merge: null,
  })
  let inspection: RetainedMergeInspection | null = null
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
      inspectMerge: async () => inspection,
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
    setInspection: (value: typeof inspection) => {
      inspection = value
    },
  }
}

it('syncs a durable local draft through fetch, integration, and publication', async () => {
  const f = await fixture()
  const draft = await f.drafts.open('a.md')
  draft.change('local contribution')
  const result = await f.drafts.sync(metadata)
  expect(result).toMatchObject({ checkpoint: { pending: false }, pending: false })
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('local contribution')
})

it('keeps typing durable while fencing ordinary publication of retained conflict paths', async () => {
  const f = await fixture()
  await f.storage.create('b.md', utf8Encode('other'))
  const draft = await f.drafts.open('a.md')
  draft.change('checkpointed body')
  f.setIntegrate(async () => ({
    id: 'merge',
    headOID: 'local',
    incomingOID: 'peer',
    baseOID: 'base',
  }))
  const stage = (oid: string) => ({
    path: 'a.md' as const,
    oid: oid.repeat(40),
    mode: 0o100644 as const,
  })
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({ syncFailure: 'conflict' })
  f.setInspection({
    id: 'merge',
    headOID: 'local',
    incomingOID: 'peer',
    baseOID: 'base',
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [
      { base: stage('d'), ours: stage('e'), theirs: stage('f') },
      {
        base: null,
        ours: { ...stage('a'), path: 'added.md' },
        theirs: { ...stage('b'), path: 'added.md' },
      },
    ],
    oursEntries: {},
    theirsEntries: {},
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null,
    acknowledgedEntries: null,
  })
  const unrelated = await f.drafts.open('b.md')
  draft.change('preserved typing')
  await expect(draft.flush()).rejects.toThrow('merge')
  const restarted = await f.create().open('a.md')
  expect(restarted.getState().currentLFBody).toBe('preserved typing')
  await expect(restarted.flush()).rejects.toThrow('merge')
  expect(draft.getState()).toMatchObject({ currentLFBody: 'preserved typing', dirty: true })
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('checkpointed body')
  unrelated.change('unrelated saved')
  await unrelated.flush()
  expect(utf8Decode((await f.storage.read('b.md')).bytes)).toBe('unrelated saved')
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
    syncFailure: 'conflict',
    refusal: { code: 'retained-merge' },
  })
  expect(f.calls).not.toContain('publish')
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
  f.setStatus(async () => ({
    changes: [{ path: vaultRelPath('a.md'), staged: true, worktree: true, conflict: false }],
    merge: null,
  }))
  await expect(f.drafts.sync(metadata)).resolves.toMatchObject({ pending: true })
  f.setStatus(async () => {
    throw new Error('observer failed')
  })
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({
    message: 'observer failed',
    syncFailure: 'local',
  })
})

it('classifies native transport refusals as offline and unrelated failures as local', async () => {
  const f = await fixture()
  f.setFetch(async () => {
    throw Object.assign(new Error('fetch unavailable'), {
      refusal: { code: 'transport', message: 'fetch unavailable' },
    })
  })
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({
    message: 'fetch unavailable',
    syncFailure: 'transport',
  })
  f.setFetch(async () => {
    throw new Error('fetch was refused')
  })
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({ syncFailure: 'local' })
  f.setFetch(async () => {})
  f.setPublish(async () => {
    throw Object.assign(new Error('push unavailable'), {
      refusal: { code: 'transport', message: 'push unavailable' },
    })
  })
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({
    message: 'push unavailable',
    syncFailure: 'transport',
  })
  f.setPublish(async () => {
    throw Object.assign(new Error('Write access to repository not granted'), {
      refusal: { code: 'permission', message: 'Write access to repository not granted' },
    })
  })
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({
    syncFailure: 'permission',
    refusal: { code: 'permission' },
  })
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
  f.setFetch(async () => {})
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
  const draft = await f.drafts.open('a.md')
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
  draft.change('queued work')
  const next = f.drafts.checkpoint(metadata)
  await Promise.resolve()
  expect(f.commit).toHaveBeenCalledOnce()
  release()
  await expect(first).rejects.toThrow()
  await expect(next).resolves.toMatchObject({ pending: false })
  expect(f.commit).toHaveBeenCalledTimes(2)
})

it('rejects pre-aborted and queued-aborted requests without checkpointing them', async () => {
  const f = await fixture()
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(f.drafts.sync(metadata, { signal: cancelled.signal })).rejects.toMatchObject({
    cancelled: true,
  })
  expect(f.commit).not.toHaveBeenCalled()
  let entered!: () => void
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    entered = resolve
  })
  f.setFetch(async () => {
    entered()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  const running = f.drafts.sync(metadata)
  await held
  const controller = new AbortController()
  const queued = f.drafts.sync(metadata, { signal: controller.signal })
  controller.abort()
  const rejected = expect(queued).rejects.toMatchObject({ cancelled: true })
  f.setFetch(async () => {})
  release()
  await running
  await rejected
  expect(f.commit).toHaveBeenCalledOnce()
})

it('drains journaled integration after cancellation before releasing a queued open', async () => {
  const f = await fixture()
  const controller = new AbortController()
  let entered!: () => void
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    entered = resolve
  })
  f.setIntegrate(async () => {
    entered()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return null
  })
  const syncing = f.drafts.sync(metadata, { signal: controller.signal })
  await held
  controller.abort()
  let opened = false
  const opening = f.drafts.open('a.md').then((handle) => {
    opened = true
    return handle
  })
  await Promise.resolve()
  expect(opened).toBe(false)
  release()
  await expect(syncing).rejects.toMatchObject({ cancelled: true })
  const handle = await opening
  expect(handle.getState().editable).toBe(true)
  expect(f.calls).not.toContain('publish')
})

it('preserves a permission refusal and the local checkpoint instead of reporting success', async () => {
  const f = await fixture()
  const draft = await f.drafts.open('a.md')
  draft.change('local work survives denied publication')
  const failure = Object.assign(new Error('permission denied'), {
    refusal: { code: 'permission', message: 'permission denied' },
  })
  f.setPublish(async () => {
    throw failure
  })
  await expect(f.drafts.sync(metadata)).rejects.toBe(failure)
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe(
    'local work survives denied publication',
  )
  expect(draft.getState().dirty).toBe(false)
})

it('keeps an unpublished checkpoint pending across restart until publication succeeds', async () => {
  const f = await fixture()
  const draft = await f.drafts.open('a.md')
  draft.change('Offline edit')
  f.setFetch(async () => {
    throw Object.assign(new Error('offline'), { refusal: { code: 'transport' } })
  })
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({ syncFailure: 'transport' })
  const reopened = f.create()
  expect(reopened.hasPendingDrafts()).toBe(true)
  f.setFetch(async () => {})
  await reopened.sync(metadata)
  expect(f.create().hasPendingDrafts()).toBe(false)
})

it('reports a retained conflict again when checkpointing a retry is refused', async () => {
  const f = await fixture()
  f.commit.mockRejectedValue(
    Object.assign(new Error('retained'), { refusal: { code: 'retained-merge' } }),
  )
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({ syncFailure: 'conflict' })
  expect(f.calls).not.toContain('publish')
})

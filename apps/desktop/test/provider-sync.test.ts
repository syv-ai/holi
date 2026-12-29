import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createProviderSyncCache } from '../src/main/plugin-host/provider-sync'

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value),
  decryptString: (value: Buffer) => value.toString(),
}
const scope = { remote: 'o/r', kind: 'mail', provider: 'p', account: 'a' }
const dirs: string[] = []

const directory = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-sync-'))
  dirs.push(dir)
  return dir
}

const waitFor = async (condition: () => boolean) => {
  while (!condition()) await new Promise((resolve) => setTimeout(resolve, 1))
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('coalesces a scoped refresh and resumes its committed cursor after restart', async () => {
  const file = join(await directory(), 'cache.enc')
  const cache = createProviderSyncCache<{ rows: string[] }>(file, storage)
  let calls = 0
  let release!: (value: { value: { rows: string[] }; cursor: string }) => void
  const adapter = {
    refresh: () => {
      calls++
      return new Promise<{ value: { rows: string[] }; cursor: string }>((resolve) => {
        release = resolve
      })
    },
  }
  const first = cache.refresh(scope, adapter)
  const second = cache.refresh(scope, adapter)
  await waitFor(() => calls > 0)
  expect(calls).toBe(1)
  release({ value: { rows: ['new'] }, cursor: 'next' })
  await expect(first).resolves.toEqual({ rows: ['new'] })
  await expect(second).resolves.toEqual({ rows: ['new'] })
  const restarted = createProviderSyncCache<{ rows: string[] }>(file, storage)
  await expect(restarted.read(scope)).resolves.toEqual({ value: { rows: ['new'] }, cursor: 'next' })
})

it('discards a delayed result after the scope is invalidated', async () => {
  const cache = createProviderSyncCache<{ rows: string[] }>(
    join(await directory(), 'cache.enc'),
    storage,
  )
  let release!: (value: { value: { rows: string[] }; cursor: string }) => void
  const pending = cache.refresh(scope, {
    refresh: () =>
      new Promise((resolve) => {
        release = resolve
      }),
  })
  await waitFor(() => Boolean(release))
  await cache.invalidate(scope)
  release({ value: { rows: ['foreign'] }, cursor: 'x' })
  await expect(pending).resolves.toBeNull()
  await expect(cache.read(scope)).resolves.toBeNull()
})

it('keeps pending work through an offline restart and removes every binding for an account', async () => {
  const file = join(await directory(), 'cache.enc')
  const cache = createProviderSyncCache<{ rows: string[] }>(file, storage)
  await cache.setPending(scope, [{ id: 'draft' }])
  await expect(
    cache.refresh(scope, {
      refresh: async () => {
        throw Error('offline')
      },
    }),
  ).resolves.toBeNull()
  const restarted = createProviderSyncCache<{ rows: string[] }>(file, storage)
  await expect(restarted.pending(scope)).resolves.toEqual([{ id: 'draft' }])
  await restarted.removeAccount('p', 'a')
  await expect(restarted.pending(scope)).resolves.toEqual([])
  await expect(restarted.read(scope)).resolves.toBeNull()
})

it('cancels work before storage loads and discards a late response', async () => {
  const cache = createProviderSyncCache<{ rows: string[] }>(
    join(await directory(), 'cache.enc'),
    storage,
  )
  let signal: AbortSignal | undefined
  let release!: (value: { value: { rows: string[] }; cursor: string }) => void
  const pending = cache.refresh(scope, {
    refresh: ({ signal: requestSignal }) => {
      signal = requestSignal
      return new Promise((resolve) => {
        release = resolve
      })
    },
  })
  await waitFor(() => Boolean(release))
  cache.cancel(scope)
  expect(signal?.aborted).toBe(true)
  release({ value: { rows: ['late'] }, cursor: 'late' })
  await expect(pending).resolves.toBeNull()
})

it('discards a response when its binding is no longer selected', async () => {
  const file = join(await directory(), 'cache.enc')
  const cache = createProviderSyncCache<{ rows: string[] }>(file, storage)
  let selected = true
  let release!: (value: { value: { rows: string[] }; cursor: string }) => void
  const request = cache.refresh(
    { ...scope, bindingId: 'old-binding' },
    {
      refresh: () =>
        new Promise((resolve) => {
          release = resolve
        }),
    },
    () => selected,
  )
  await waitFor(() => Boolean(release))
  selected = false
  release({ value: { rows: ['foreign'] }, cursor: 'old' })
  await expect(request).resolves.toBeNull()
  await expect(cache.read({ ...scope, bindingId: 'old-binding' })).resolves.toBeNull()
})

it('rebuilds an expired cursor and preserves the previous snapshot when rebuilding fails', async () => {
  const cache = createProviderSyncCache<{ rows: string[] }>(
    join(await directory(), 'cache.enc'),
    storage,
  )
  await cache.refresh(scope, {
    refresh: async () => ({ value: { rows: ['kept'] }, cursor: 'old' }),
  })
  let cursors: (string | null)[] = []
  const result = await cache.refresh(scope, {
    refresh: async ({ cursor }) => {
      cursors.push(cursor)
      if (cursor) return { value: { rows: [] }, cursor: null, expired: true }
      throw Error('offline')
    },
  })
  expect(cursors).toEqual(['old', null])
  expect(result).toBeNull()
  await expect(cache.read(scope)).resolves.toEqual({ value: { rows: ['kept'] }, cursor: 'old' })
})

it('rejects a pending write cancelled before the cache opens', async () => {
  const cache = createProviderSyncCache(join(await directory(), 'cache.enc'), storage)
  let active = true
  const saving = cache.setPending(scope, ['draft'], () => active)
  active = false
  await expect(saving).rejects.toThrow()
  expect(await cache.pending(scope)).toEqual([])
})

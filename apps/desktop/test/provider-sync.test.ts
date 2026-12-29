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

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('coalesces a scoped refresh and resumes its committed cursor after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-sync-'))
  dirs.push(dir)
  const file = join(dir, 'cache.enc')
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
  while (calls === 0) await new Promise((resolve) => setTimeout(resolve, 1))
  expect(calls).toBe(1)
  release({ value: { rows: ['new'] }, cursor: 'next' })
  await expect(first).resolves.toEqual({ rows: ['new'] })
  await expect(second).resolves.toEqual({ rows: ['new'] })
  cache.dispose()
  const restarted = createProviderSyncCache<{ rows: string[] }>(file, storage)
  await expect(restarted.read(scope)).resolves.toEqual({ value: { rows: ['new'] }, cursor: 'next' })
})

it('discards a delayed result after the scope is invalidated', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-sync-'))
  dirs.push(dir)
  const cache = createProviderSyncCache<{ rows: string[] }>(join(dir, 'cache.enc'), storage)
  let release!: (value: { value: { rows: string[] }; cursor: string }) => void
  const pending = cache.refresh(scope, {
    refresh: () =>
      new Promise((resolve) => {
        release = resolve
      }),
  })
  while (!release) await new Promise((resolve) => setTimeout(resolve, 1))
  await cache.invalidate(scope)
  release({ value: { rows: ['foreign'] }, cursor: 'x' })
  await expect(pending).resolves.toBeNull()
  await expect(cache.read(scope)).resolves.toBeNull()
})

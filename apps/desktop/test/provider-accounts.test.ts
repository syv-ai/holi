import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createProviderAccounts } from '../src/main/plugin-host/provider-accounts'

const dirs: string[] = []
const storage = {
  available: true,
  isEncryptionAvailable() {
    return this.available
  },
  encryptString(value: string) {
    return Buffer.from(value.split('').reverse().join(''))
  },
  decryptString(value: Buffer) {
    return value.toString().split('').reverse().join('')
  },
}

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'provider-accounts-'))
  dirs.push(dir)
  return createProviderAccounts(join(dir, 'accounts.enc'), storage)
}

afterEach(async () => {
  storage.available = true
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('keeps vault service bindings independent and separates unlink from removal', async () => {
  const accounts = await store()
  await accounts.register('google', 'identity', 'secret')
  expect(await accounts.secret('google', 'identity')).toBeNull()
  const first = { remote: 'a/repo', kind: 'mail' as const, provider: 'google', account: 'identity' }
  const second = { ...first, remote: 'b/repo' }
  await accounts.bind({ ...first, resources: { folders: ['inbox-a'] } })
  expect(await accounts.secret('google', 'identity')).toBe('secret')
  await accounts.bind({ ...second, resources: { folders: ['inbox-b'] } })
  await accounts.unlink(first)
  expect(await accounts.binding(first)).toBeNull()
  expect(await accounts.binding(second)).toMatchObject({ resources: { folders: ['inbox-b'] } })
  expect(await accounts.secret('google', 'identity')).toBe('secret')
  await accounts.remove('google', 'identity')
  expect(await accounts.binding(second)).toBeNull()
})

it('preserves accounts across restart and fails closed when secure storage is unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-accounts-'))
  dirs.push(dir)
  const file = join(dir, 'accounts.enc')
  const initial = createProviderAccounts(file, storage)
  await initial.register('google', 'identity', 'secret')
  await initial.bind({
    remote: 'a/repo',
    kind: 'calendar',
    provider: 'google',
    account: 'identity',
    resources: {},
  })
  const restarted = createProviderAccounts(file, storage)
  expect(await restarted.secret('google', 'identity')).toBe('secret')
  storage.available = false
  await expect(initial.register('google', 'other', 'secret')).rejects.toThrow(
    'secure storage unavailable',
  )
})

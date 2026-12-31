import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createProviderAccounts } from '../src/main/plugin-host/provider-accounts'
import { createProviderSyncCache } from '../src/main/plugin-host/provider-sync'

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

it('persists independent explicit service selections per vault', async () => {
  const accounts = await store()
  await accounts.register('google', 'work', 'google-secret')
  await accounts.register('proton', 'personal', 'proton-secret')
  const google = { remote: 'a/repo', kind: 'mail' as const, provider: 'google', account: 'work' }
  const proton = {
    remote: 'b/repo',
    kind: 'mail' as const,
    provider: 'proton',
    account: 'personal',
  }
  await accounts.bind({ ...google, resources: {} })
  await accounts.bind({ ...proton, resources: {} })
  await accounts.select('a/repo', 'mail', {
    provider: 'google',
    account: 'work',
    bindingId: (await accounts.binding(google))!.bindingId,
  })
  await accounts.select('a/repo', 'calendar', null)
  await accounts.select('b/repo', 'mail', {
    provider: 'proton',
    account: 'personal',
    bindingId: (await accounts.binding(proton))!.bindingId,
  })
  const restarted = createProviderAccounts(join(dirs[0]!, 'accounts.enc'), storage)
  expect(await restarted.selections('a/repo')).toEqual({
    mail: {
      provider: 'google',
      account: 'work',
      bindingId: (await accounts.binding(google))!.bindingId,
    },
    calendar: null,
  })
  expect(await restarted.selections('b/repo')).toEqual({
    mail: {
      provider: 'proton',
      account: 'personal',
      bindingId: (await accounts.binding(proton))!.bindingId,
    },
  })
})

it('rejects stale binding selections and preserves them as unavailable after unlink', async () => {
  const accounts = await store()
  await accounts.register('proton', 'personal', 'secret')
  const binding = {
    remote: 'a/repo',
    kind: 'mail' as const,
    provider: 'proton',
    account: 'personal',
    resources: {},
  }
  await accounts.bind(binding)
  const bindingId = (await accounts.binding(binding))!.bindingId
  await expect(
    accounts.select('a/repo', 'mail', {
      provider: 'proton',
      account: 'personal',
      bindingId: 'stale-binding',
    }),
  ).rejects.toThrow('provider binding unavailable')
  await accounts.select('a/repo', 'mail', {
    provider: 'proton',
    account: 'personal',
    bindingId,
  })
  await accounts.unlink(binding)
  const restarted = createProviderAccounts(join(dirs[0]!, 'accounts.enc'), storage)
  expect(await restarted.selections('a/repo')).toEqual({
    mail: { provider: 'proton', account: 'personal', bindingId },
  })
  expect(await restarted.binding(binding)).toBeNull()
})

it('keeps vault service bindings independent and separates unlink from removal', async () => {
  const accounts = await store()
  await accounts.register('google', 'identity', 'secret')
  await expect(accounts.register('google', 'identity', 'replacement')).rejects.toThrow(
    'provider account is already registered',
  )
  const first = { remote: 'a/repo', kind: 'mail' as const, provider: 'google', account: 'identity' }
  const second = { ...first, remote: 'b/repo' }
  expect(await accounts.secret(first)).toBeNull()
  await accounts.bind({ ...first, resources: { folders: ['inbox-a'] } })
  await accounts.bind({ ...second, resources: { folders: ['inbox-b'] } })
  expect((await accounts.secret(first))?.secret).toBe('secret')
  await accounts.unlink(first)
  expect(await accounts.binding(first)).toBeNull()
  expect(await accounts.binding(second)).toMatchObject({ resources: { folders: ['inbox-b'] } })
  expect(await accounts.secret(first)).toBeNull()
  expect((await accounts.secret(second))?.secret).toBe('secret')
  await accounts.revoke('google', 'identity', (await accounts.secret(second))!.revision)
  expect(await accounts.list('google')).toEqual([{ account: 'identity', connected: false }])
  expect(await accounts.binding(second)).not.toBeNull()
  await accounts.reconnect('google', 'identity', 'new-secret')
  expect((await accounts.secret(second))?.secret).toBe('new-secret')
  await accounts.remove('google', 'identity')
  expect(await accounts.binding(second)).toBeNull()
})

it('scopes account impact and rejects destructive actions after bindings change', async () => {
  const accounts = await store()
  const first = {
    remote: 'a/vault',
    provider: 'provider',
    account: 'same-name',
    kind: 'mail' as const,
    resources: {},
  }
  const second = { ...first, remote: 'b/vault', kind: 'calendar' as const }
  const unrelated = { ...first, provider: 'other' }
  await accounts.register('provider', 'same-name', 'secret')
  await accounts.register('other', 'same-name', 'secret')
  await accounts.bind(first)
  await accounts.bind(second)
  await accounts.bind(unrelated)
  const observed = await accounts.accountBindings('provider', 'same-name')
  expect(observed[0]).not.toHaveProperty('resources')
  expect(observed.map(({ remote, kind }) => [remote, kind])).toEqual([
    ['a/vault', 'mail'],
    ['b/vault', 'calendar'],
  ])
  await accounts.bind({ ...first, resources: { folders: ['inbox'] } })
  await expect(
    accounts.reconnect(
      'provider',
      'same-name',
      'replacement',
      undefined,
      observed.map((b) => b.bindingId),
    ),
  ).rejects.toThrow('provider account impact changed')
  expect((await accounts.secret(first))?.secret).toBe('secret')
  await expect(
    accounts.remove(
      'provider',
      'same-name',
      undefined,
      observed.map(({ bindingId }) => bindingId),
    ),
  ).rejects.toThrow('provider account impact changed')
  expect((await accounts.list('provider'))[0]?.connected).toBe(true)
  expect((await accounts.secret(unrelated))?.secret).toBe('secret')
})

it('preserves accounts across restart and fails closed when secure storage is unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-accounts-'))
  dirs.push(dir)
  const file = join(dir, 'accounts.enc')
  const initial = createProviderAccounts(file, storage)
  await initial.register('google', 'identity', 'secret')
  const binding = {
    remote: 'a/repo',
    kind: 'calendar' as const,
    provider: 'google',
    account: 'identity',
  }
  await initial.bind({ ...binding, resources: {} })
  const restarted = createProviderAccounts(file, storage)
  expect((await restarted.secret(binding))?.secret).toBe('secret')
  storage.available = false
  await expect(initial.register('google', 'other', 'secret')).rejects.toThrow(
    'secure storage unavailable',
  )
})

it('refuses insecure storage and prevents backend errors from disclosing grants', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-accounts-'))
  dirs.push(dir)
  const file = join(dir, 'accounts.enc')
  const insecure = createProviderAccounts(file, {
    ...storage,
    getSelectedStorageBackend: () => 'basic_text',
  })
  await expect(insecure.register('provider', 'a', 'private')).rejects.toThrow(
    'secure storage unavailable',
  )
  const broken = createProviderAccounts(file, {
    ...storage,
    encryptString(value) {
      throw new Error(value)
    },
  })
  await expect(broken.register('provider', 'a', 'private')).rejects.toThrow(
    /^provider account registry unavailable$/,
  )
  expect(await createProviderAccounts(file, storage).list('provider')).toEqual([])
})

it('atomically replaces one vault binding group and rejects stale disconnects', async () => {
  const accounts = await store()
  await accounts.register('proton', 'old', 'old-grant')
  await accounts.register('proton', 'elsewhere', 'other-vault-grant')
  for (const kind of ['mail', 'calendar', 'contacts'] as const)
    await accounts.bind({
      remote: 'a/vault',
      kind,
      provider: 'proton',
      account: 'old',
      resources: {},
    })
  await accounts.bind({
    remote: 'b/vault',
    kind: 'mail',
    provider: 'proton',
    account: 'elsewhere',
    resources: {},
  })
  const observed = await accounts.bindings('a/vault', 'proton')
  const ids = observed.map(({ bindingId }) => bindingId)
  await accounts.replaceGroup('a/vault', 'proton', ids, {
    account: 'new',
    secret: 'verified-grant',
    metadata: 'verified identity',
  })
  expect(
    (await accounts.bindings('a/vault', 'proton')).map(({ kind, account }) => [kind, account]),
  ).toEqual([
    ['mail', 'new'],
    ['calendar', 'new'],
    ['contacts', 'new'],
  ])
  expect((await accounts.bindings('b/vault', 'proton'))[0]?.account).toBe('elsewhere')
  expect(await accounts.metadata('proton', 'new')).toBe('verified identity')
  await expect(accounts.replaceGroup('a/vault', 'proton', ids, null)).rejects.toThrow(
    'provider account impact changed',
  )
  const current = (await accounts.bindings('a/vault', 'proton')).map(({ bindingId }) => bindingId)
  let active = true
  const pending = accounts.replaceGroup(
    'a/vault',
    'proton',
    current,
    { account: 'cancelled', secret: 'uncommitted' },
    () => active,
  )
  active = false
  await expect(pending).rejects.toThrow()
  expect((await accounts.bindings('a/vault', 'proton')).map(({ account }) => account)).toEqual([
    'new',
    'new',
    'new',
  ])
  await accounts.replaceGroup('a/vault', 'proton', current, null)
  expect(await accounts.bindings('a/vault', 'proton')).toEqual([])
  expect(
    (
      await accounts.secret({
        remote: 'b/vault',
        kind: 'mail',
        provider: 'proton',
        account: 'elsewhere',
      })
    )?.secret,
  ).toBe('other-vault-grant')
})

it('does not publish an account change after activation ends', async () => {
  const accounts = await store()
  await accounts.register('provider', 'a', 'grant')
  let active = true
  const pending = accounts.remove('provider', 'a', () => active)
  active = false
  await expect(pending).rejects.toThrow()
  expect(await accounts.list('provider')).toEqual([{ account: 'a', connected: true }])
})

it('keeps a replacement grant when another vault reports a delayed rejection', async () => {
  const accounts = await store()
  const first = {
    remote: 'a/vault',
    provider: 'other',
    account: 'me',
    kind: 'mail' as const,
    resources: {},
  }
  const second = { ...first, remote: 'b/vault' }
  await accounts.register('other', 'me', 'old')
  await accounts.bind(first)
  await accounts.bind(second)
  const observed = await accounts.secret(first)
  await accounts.reconnect('other', 'me', 'replacement')
  await accounts.revoke('other', 'me', observed!.revision, undefined, 'safe-reconnect-data')
  expect((await accounts.secret(second))?.secret).toBe('replacement')
  expect(await accounts.metadata('other', 'me')).toBeNull()
})

it('retains only encrypted reconnect metadata after revoking the observed grant', async () => {
  const accounts = await store()
  const binding = {
    remote: 'a/vault',
    provider: 'standards',
    account: 'mail-account',
    kind: 'mail' as const,
    resources: {},
  }
  await accounts.register('standards', 'mail-account', 'password')
  await accounts.bind(binding)
  const observed = await accounts.secret(binding)
  await accounts.revoke(
    'standards',
    'mail-account',
    observed!.revision,
    undefined,
    'account identity',
  )
  expect(await accounts.secret(binding)).toBeNull()
  expect(await accounts.metadata('standards', 'mail-account')).toBe('account identity')
})

it('takes selections at bind time and rejects unreadable replacements', async () => {
  const accounts = await store()
  await accounts.register('other', 'me', 'grant')
  const binding = {
    remote: 'a/vault',
    provider: 'other',
    account: 'me',
    kind: 'mail' as const,
    resources: { folders: ['inbox'] },
  }
  const saving = accounts.bind(binding)
  binding.resources.folders[0] = 'sent'
  await saving
  const originalBindingId = (await accounts.binding(binding))?.bindingId
  expect((await accounts.binding(binding))?.resources.folders).toEqual(['inbox'])
  await accounts.bind({ ...binding, resources: { folders: ['inbox'] } })
  expect((await accounts.binding(binding))?.bindingId).toBe(originalBindingId)
  await accounts.bind({ ...binding, resources: { folders: ['sent'] } })
  expect((await accounts.binding(binding))?.bindingId).not.toBe(originalBindingId)
  binding.resources.folders.length = 3
  await expect(accounts.bind(binding)).rejects.toThrow()
  expect((await accounts.binding(binding))?.resources.folders).toEqual(['sent'])
})

it('restores only the exact selected Proton binding after reapproval', async () => {
  const accounts = await store()
  const remote = 'a/repo'
  const provider = 'proton'
  const replacement = { account: 'work', secret: 'initial' }
  await accounts.replaceGroup(remote, provider, [], replacement)
  const before = await accounts.bindings(remote, provider)
  const mail = before.find((item) => item.kind === 'mail')!
  await accounts.select(remote, 'mail', { provider, account: 'work', bindingId: mail.bindingId })
  await accounts.select(remote, 'calendar', null)
  const grant = (await accounts.secret(mail))!
  const cache = createProviderSyncCache(join(dirs.at(-1)!, 'sync.enc'), storage)
  const pending = 'unresolved-proton-send'
  await cache.setPending(mail, [pending])
  await accounts.revoke(provider, 'work', grant.revision)
  expect(await accounts.access(mail)).toBeNull()
  await accounts.replaceGroup(
    remote,
    provider,
    before.map((item) => item.bindingId),
    {
      ...replacement,
      secret: 'approved',
    },
  )
  const after = (await accounts.access(mail))!
  expect(after.bindingId).not.toBe(mail.bindingId)
  expect(await cache.pending({ ...mail, ...after })).toEqual([pending])
  expect(await accounts.selections(remote)).toEqual({
    mail: { provider, account: 'work', bindingId: after.bindingId },
    calendar: null,
  })
  await accounts.revoke(provider, 'work', grant.revision)
  expect(await accounts.access(mail)).not.toBeNull()
})

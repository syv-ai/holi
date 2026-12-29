import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createGoogleAccounts } from '../main/accounts'
import { createClientStore, resolveClient } from '../main/credentials'
import { createVaultAccounts } from '../main/vault-accounts'
import { GoogleTokenStore } from '../main/token-store'
import { GOOGLE_SCOPES } from '../main/session'
import type { LoopbackServer } from '../main/loopback-flow'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

const encryptionKey = randomBytes(32)
const storage = {
  isEncryptionAvailable: () => true,
  encryptString(plain: string) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, nonce)
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
  },
  decryptString(encrypted: Buffer) {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, encrypted.subarray(0, 12))
    decipher.setAuthTag(encrypted.subarray(12, 28))
    return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString()
  },
}

it('restores a historical v1 encrypted own client and keeps it selected for its legacy grant', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'holi-client-upgrade-'))
  directories.push(directory)
  const path = join(directory, 'google-client.enc')
  const client = { id: 'historical.apps.googleusercontent.com', secret: 'synthetic-secret' }
  await writeFile(
    path,
    JSON.stringify({
      v: 1,
      data: storage.encryptString(JSON.stringify(client)).toString('base64'),
    }),
  )

  const store = createClientStore(path, storage)
  const restored = await store.read()

  expect(restored).toEqual(client)
  expect(resolveClient(restored).source).toBe('own')
})

it.each(['read', 'readVault', 'hasVault'] as const)(
  'keeps decrypted client payloads out of %s failures',
  async (operation) => {
    const directory = await mkdtemp(join(tmpdir(), 'holi-client-private-error-'))
    directories.push(directory)
    const path = join(directory, 'google-client.enc')
    const privateText = 'S3cr3t'
    await writeFile(
      path,
      JSON.stringify({
        v: 1,
        data: storage.encryptString(privateText).toString('base64'),
      }),
    )
    const before = await readFile(path, 'utf8')
    const store = createClientStore(path, storage)
    const failure = await store[operation]('synthetic/vault').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).not.toContain(privateText)
    expect((failure as Error).cause).toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe(before)
  },
)

it('preserves a legacy grant when the own-client store is temporarily unreadable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'holi-client-recovery-'))
  directories.push(directory)
  const clientPath = join(directory, 'google-client.enc')
  const tokenPath = join(directory, 'google-auth.enc')
  const remote = 'synthetic/vault'
  const subject = 'synthetic-subject'
  const ownClient = {
    id: 'legacy.apps.googleusercontent.com',
    secret: 'synthetic-secret',
  }
  await writeFile(
    clientPath,
    JSON.stringify({
      v: 1,
      data: storage.encryptString(JSON.stringify(ownClient)).toString('base64'),
    }),
  )
  let backend = 'keychain'
  const tokens = new GoogleTokenStore(tokenPath, {
    ...storage,
    getSelectedStorageBackend: () => backend,
  })
  await tokens.write({
    grant: {
      sub: subject,
      email: 'synthetic@example.test',
      refreshToken: 'legacy-refresh',
      accessToken: 'expired-access',
      expiresAt: 0,
      scopes: [...GOOGLE_SCOPES],
    },
  })
  const vaults = createVaultAccounts(join(directory, 'google-vault-accounts.json'))
  await vaults.link(remote, subject)
  let failNextDecrypt = true
  const recoveringStorage = {
    ...storage,
    decryptString(encrypted: Buffer) {
      if (failNextDecrypt) {
        failNextDecrypt = false
        throw new Error('temporary keychain failure')
      }
      return storage.decryptString(encrypted)
    },
  }
  const clients = createClientStore(clientPath, recoveringStorage)
  const requests: Array<{ client_id: string | null; refresh_token: string | null }> = []
  const create = (clientStore = clients) =>
    createGoogleAccounts({
      store: tokens,
      vaults,
      clients: clientStore,
      env: {},
      now: () => 10_000,
      listen: async (): Promise<LoopbackServer> => ({
        port: 1,
        waitForRedirect: () => new Promise(() => {}),
        close: () => {},
      }),
      openBrowser: async () => {},
      fetch: (async (url: string, init?: RequestInit) => {
        const body = new URLSearchParams(String(init?.body))
        if (String(url) === 'https://oauth2.googleapis.com/token') {
          requests.push({
            client_id: body.get('client_id'),
            refresh_token: body.get('refresh_token'),
          })
          if (
            body.get('client_id') !== ownClient.id ||
            body.get('client_secret') !== ownClient.secret
          )
            return new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 })
          return new Response(
            JSON.stringify({
              access_token: 'recovered-access',
              refresh_token: 'recovered-refresh',
              expires_in: 3600,
              scope: GOOGLE_SCOPES.join(' '),
            }),
          )
        }
        if (String(url) === 'https://oauth2.googleapis.com/revoke')
          return new Response('{}', { status: 200 })
        throw new Error(`Unexpected request: ${String(url)}`)
      }) as typeof fetch,
    })

  const paths = [clientPath, tokenPath, join(directory, 'google-vault-accounts.json')]
  const before = await Promise.all(paths.map((path) => readFile(path, 'utf8')))
  await expect(create()).rejects.toThrow()
  expect(await Promise.all(paths.map((path) => readFile(path, 'utf8')))).toEqual(before)

  const persisted = await tokens.read()
  expect(persisted.grant).toMatchObject({
    sub: subject,
    refreshToken: 'legacy-refresh',
    accessToken: 'expired-access',
  })
  const second = 'synthetic/other'
  await vaults.link(second, subject)
  const blocked = createClientStore(clientPath, {
    ...storage,
    getSelectedStorageBackend: () => 'basic_text',
  })
  await expect(create(blocked)).rejects.toThrow(/keychain/)
  expect(await readFile(clientPath, 'utf8')).toBe(before[0])
  expect(await vaults.subFor(remote)).not.toBe(subject)
  expect(await vaults.subFor(second)).toBe(subject)
  const reopened = await create()
  expect(await reopened.overview(remote)).toMatchObject({
    state: 'connected',
    client: { id: ownClient.id, source: 'own' },
    account: { email: 'synthetic@example.test' },
  })
  const listed = reopened.list(remote)
  expect(listed).toHaveLength(1)
  const session = await reopened.sessionFor(remote, listed[0]!.sub)
  backend = 'basic_text'
  await expect(session!.getAccessToken()).rejects.toThrow(/keychain/)
  expect(requests).toEqual([])
  backend = 'keychain'
  expect(await session!.getAccessToken()).toBe('recovered-access')
  const restarted = await create()
  expect(restarted.list(remote)).toEqual(listed)
  expect(restarted.list(second)).toHaveLength(1)
  expect(restarted.list(second)[0]!.sub).not.toBe(listed[0]!.sub)
  expect(await (await restarted.sessionFor(second))!.getAccessToken()).toBe('recovered-access')
  expect(await clients.readVault(second)).toEqual(ownClient)
  expect(requests).toEqual([{ client_id: ownClient.id, refresh_token: 'legacy-refresh' }])
  expect(Object.values(await tokens.read())).toMatchObject([
    { client: ownClient, refreshToken: 'recovered-refresh' },
  ])
})

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createGoogleAccounts } from '../main/accounts'
import { createClientStore, resolveClient, type GoogleClient } from '../main/credentials'
import { createVaultAccounts } from '../main/vault-accounts'
import { GoogleTokenStore } from '../main/token-store'
import { GOOGLE_SCOPES } from '../main/session'
import type { LoopbackServer } from '../main/loopback-flow'
import { googleConnectionId } from '../main/connection-id'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(`encrypted:${plain}`),
  decryptString: (encrypted: Buffer) => encrypted.toString().replace(/^encrypted:/, ''),
}

it('restores a historical v1 encrypted own client and keeps it selected for its legacy grant', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'holi-client-upgrade-'))
  directories.push(directory)
  const path = join(directory, 'google-client.enc')
  const client = { id: 'historical.apps.googleusercontent.com', secret: 'synthetic-secret' }
  await writeFile(
    path,
    JSON.stringify({ v: 1, data: Buffer.from(JSON.stringify(client)).toString('base64') }),
  )

  const store = createClientStore(path, storage)
  const restored = await store.read()

  expect(restored).toEqual(client)
  expect(resolveClient(restored).source).toBe('own')
})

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
  const tokens = new GoogleTokenStore(tokenPath, storage)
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
  const create = () =>
    createGoogleAccounts({
      store: tokens,
      vaults,
      clients,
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

  const startup = await create().catch(() => null)
  if (startup) {
    const listed = startup.list(remote)
    expect(listed).toHaveLength(1)
    const session = await startup.sessionFor(remote, listed[0]!.sub)
    await session!.getAccessToken()
    expect(requests).toEqual([{ client_id: ownClient.id, refresh_token: 'legacy-refresh' }])
    expect(
      (await tokens.read())[googleConnectionId('$grant', ownClient.id, subject)],
    ).toMatchObject({
      client: ownClient,
      refreshToken: 'recovered-refresh',
    })
    return
  }

  const persisted = await tokens.read()
  expect(persisted.grant).toMatchObject({
    sub: subject,
    refreshToken: 'legacy-refresh',
    accessToken: 'expired-access',
  })
  expect(persisted[googleConnectionId('$grant', ownClient.id, subject)]).toBeUndefined()
  const reopened = await create()
  const listed = reopened.list(remote)
  expect(listed).toHaveLength(1)
  const session = await reopened.sessionFor(remote, listed[0]!.sub)
  expect(await session!.getAccessToken()).toBe('recovered-access')
  expect(requests).toEqual([{ client_id: ownClient.id, refresh_token: 'legacy-refresh' }])
})

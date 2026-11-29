import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createClientStore, resolveClient } from '../main/credentials'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

it('restores a historical v1 encrypted own client and keeps it selected for its legacy grant', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'holi-client-upgrade-'))
  directories.push(directory)
  const path = join(directory, 'google-client.enc')
  const client = { id: 'historical.apps.googleusercontent.com', secret: 'synthetic-secret' }
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(plain),
    decryptString: (encrypted: Buffer) => encrypted.toString(),
  }
  await writeFile(
    path,
    JSON.stringify({ v: 1, data: Buffer.from(JSON.stringify(client)).toString('base64') }),
  )

  const store = createClientStore(path, storage)
  const restored = await store.read()

  expect(restored).toEqual(client)
  expect(resolveClient(restored).source).toBe('own')
})

/**
 * One secret kept in `userData`, encrypted with the OS keychain
 * (`safeStorage`): the Discord bot's token. Never in a vault, never sent to
 * the window; settings only learn whether one is set.
 *
 * No `electron` import: the keychain comes in, so the tests run under plain
 * Node.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SafeStorageLike } from '../../../main/plugin-api'

export interface SecretFile {
  read(): Promise<string | null>
  write(value: string | null): Promise<void>
}

export function secretFile(path: string, storage: SafeStorageLike): SecretFile {
  let cached: { value: string | null } | null = null
  return {
    async read() {
      if (cached !== null) return cached.value
      const bytes = await readFile(path).catch(() => null)
      let value: string | null = null
      if (bytes !== null && storage.isEncryptionAvailable()) {
        try {
          value = storage.decryptString(bytes)
        } catch {
          value = null
        }
      }
      cached = { value }
      return value
    },
    async write(value) {
      if (value === null) {
        await rm(path, { force: true })
      } else {
        if (!storage.isEncryptionAvailable()) {
          throw new Error('This machine has no keychain to keep the token in')
        }
        await mkdir(dirname(path), { recursive: true })
        await writeFile(`${path}.tmp`, storage.encryptString(value))
        await rename(`${path}.tmp`, path)
      }
      cached = { value }
    },
  }
}

import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SafeStorageLike } from './github/token-store'

export type SignApproval = (remote: string, path: string, fingerprint: string) => string | undefined

export function approvalSigner(
  userData: string,
  credentials: SafeStorageLike,
  domain: 'automations' | 'holis',
): SignApproval {
  const file = join(userData, 'approval-key.enc')
  let key: Buffer | undefined
  return (remote, path, fingerprint) => {
    try {
      if (!key) {
        if (
          !credentials.isEncryptionAvailable() ||
          credentials.getSelectedStorageBackend?.() === 'basic_text'
        )
          return undefined
        let encrypted: Buffer
        try {
          encrypted = readFileSync(file)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
          encrypted = credentials.encryptString(randomBytes(32).toString('hex'))
          writeFileSync(file, encrypted, { flag: 'wx', mode: 0o600 })
        }
        const plain = credentials.decryptString(encrypted)
        if (!/^[a-f0-9]{64}$/.test(plain)) return undefined
        key = Buffer.from(plain, 'hex')
      }
      return createHmac('sha256', key)
        .update(JSON.stringify([domain, remote, path, fingerprint]))
        .digest('hex')
    } catch {
      return undefined
    }
  }
}

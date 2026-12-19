import type { SafeStorageLike } from '../../src/main/plugin-api'

export const testCredentials: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(plain, 'utf8'),
  decryptString: (stored) => stored.toString('utf8'),
}

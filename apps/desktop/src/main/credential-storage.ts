import { safeStorage } from 'electron'
import type { SafeStorageLike } from './github/token-store'

let storage: SafeStorageLike | null = null

export function credentialStorage(): SafeStorageLike {
  return storage ?? safeStorage
}

export function keepCredentialsIn(next: SafeStorageLike): void {
  storage = next
}

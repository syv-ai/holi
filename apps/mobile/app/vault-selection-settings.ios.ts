import { flush, getString, remove, setString } from '@nativescript/core/application-settings'
import type { VaultSelectionStore } from './vault-selection-registry'

export const vaultSelectionSettings: VaultSelectionStore = {
  get(key) {
    try {
      return getString(key)
    } catch {
      throw new Error('Vault selections could not be read or saved')
    }
  },
  set(key, value) {
    let previous: string | undefined
    try {
      previous = getString(key)
    } catch {
      throw new Error('Vault selections could not be read or saved')
    }
    try {
      setString(key, value)
      if (!flush()) throw new Error('flush failed')
    } catch {
      try {
        if (previous === undefined) remove(key)
        else setString(key, previous)
        flush()
      } catch {
        /* retain sanitized failure */
      }
      throw new Error('Vault selections could not be read or saved')
    }
  },
}

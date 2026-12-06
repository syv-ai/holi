import { flush, getString, remove, setString } from '@nativescript/core/application-settings'
import { createVaultSelectionRegistry, type VaultSelectionStore } from './vault-selection-registry'

// A failed restoration leaves the native cache/disk outcome uncertain. Refuse all
// subsequent access to that key, including from reconstructed registry handles.
const uncertain = new Set<string>()
const failure = () => new Error('Vault selections could not be read or saved')

const vaultSelectionSettings: VaultSelectionStore = {
  get(key) {
    if (uncertain.has(key)) throw failure()
    try {
      return getString(key)
    } catch {
      throw new Error('Vault selections could not be read or saved')
    }
  },
  set(key, value) {
    if (uncertain.has(key)) throw failure()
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
        if (!flush()) uncertain.add(key)
      } catch {
        uncertain.add(key)
      }
      throw new Error('Vault selections could not be read or saved')
    }
  },
}

/** Native composition entry; each handle reads current machine-local preferences. */
export function createNativeVaultSelectionRegistry() {
  return createVaultSelectionRegistry(vaultSelectionSettings)
}

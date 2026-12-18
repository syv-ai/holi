import type { createStore } from 'jotai'
import { loadVaultsAtom, openVaultAtom } from '@/state/vaults'

export function vaultWorkflow(store: ReturnType<typeof createStore>) {
  return {
    loadRegistered: () => store.set(loadVaultsAtom),
    open: (remote: string) => store.set(openVaultAtom, remote),
  }
}

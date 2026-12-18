import { atom } from 'jotai'
import { flushAllBuffers, freezeBuffers } from '@/lib/buffer-registry'
import { activeRemoteAtom, openedRemoteAtom } from './vaults'

export const switchVaultAtom = atom(null, async (get, set, remote: string): Promise<void> => {
  if (remote === get(activeRemoteAtom)) return
  const release = freezeBuffers()
  try {
    await flushAllBuffers()
    set(openedRemoteAtom, null)
    set(activeRemoteAtom, remote)
  } finally {
    release()
  }
})

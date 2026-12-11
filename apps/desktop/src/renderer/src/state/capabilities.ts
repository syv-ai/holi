import { atom, useAtomValue } from 'jotai'
import { loadable } from 'jotai/utils'
import { trpc } from '@/lib/trpc'
import { enabledPluginsAtom } from './plugins'
import { activeRemoteAtom } from './vaults'

const enabledKeyAtom = atom((get) => [...get(enabledPluginsAtom)].sort().join(','))

const NONE: ReadonlySet<string> = new Set()

const capabilityNamesAtom = atom(async (get): Promise<ReadonlySet<string>> => {
  const remote = get(activeRemoteAtom)
  get(enabledKeyAtom)
  if (remote === null) return NONE
  return new Set(await trpc.cap.names.query({ remote }))
})

const loadedNamesAtom = loadable(capabilityNamesAtom)

export function useHasCapability(name: string): boolean {
  return useCapabilityAvailability(name) === 'available'
}

export function useCapabilityAvailability(name: string): 'available' | 'unavailable' | 'unknown' {
  const names = useAtomValue(loadedNamesAtom)
  if (names.state !== 'hasData') return 'unknown'
  return names.data.has(name) ? 'available' : 'unavailable'
}

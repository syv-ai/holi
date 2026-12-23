import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useMemo } from 'react'

import { agentStartableAtom } from '@/state/agent-service'
import { surfacesAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'

export const newAppRequestAtom = atom<{ remote: string; parent: string } | null>(null)

const newAppOfferedAtom = atom(
  (get): boolean =>
    get(activeRemoteAtom) !== null &&
    get(surfacesAtom).get('app')?.newPrompt !== undefined &&
    get(agentStartableAtom),
)

const askNewAppAtom = atom(null, (get, set, parent: string) => {
  const remote = get(activeRemoteAtom)
  if (remote !== null && get(newAppOfferedAtom)) set(newAppRequestAtom, { remote, parent })
})

export function useNewApp(): ((parent?: string) => void) | undefined {
  const offered = useAtomValue(newAppOfferedAtom)
  const ask = useSetAtom(askNewAppAtom)
  return useMemo(() => (offered ? (parent = '') => ask(parent) : undefined), [offered, ask])
}

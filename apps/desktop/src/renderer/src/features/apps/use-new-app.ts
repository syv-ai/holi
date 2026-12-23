import { useAtomValue, useSetAtom } from 'jotai'
import { useMemo } from 'react'

import { askNewAppAtom, newAppOfferedAtom } from './new-app-request'

export function useNewApp(): ((parent?: string) => void) | undefined {
  const offered = useAtomValue(newAppOfferedAtom)
  const ask = useSetAtom(askNewAppAtom)
  return useMemo(() => (offered ? (parent = '') => ask(parent) : undefined), [offered, ask])
}

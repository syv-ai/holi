import { HOLIS_READY, type PickableHoli } from '@holi/shared'
import { useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import { activeRemoteAtom, useHasCapability } from '@/plugin-api'
import { holisCap } from './holis-cap'

export function useHolis(): readonly PickableHoli[] {
  const remote = useAtomValue(activeRemoteAtom)
  const has = useHasCapability('holis.send')
  const [list, setList] = useState<readonly PickableHoli[]>([])
  useEffect(() => {
    if (!HOLIS_READY || remote === null || !has) {
      setList([])
      return
    }
    let gone = false
    void holisCap.list(remote).then(
      (all) => {
        if (!gone) setList(all.filter((h) => h.status !== 'invalid'))
      },
      () => {},
    )
    return () => {
      gone = true
    }
  }, [remote, has])
  return list
}

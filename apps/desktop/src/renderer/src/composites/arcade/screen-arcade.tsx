import { useAtomValue } from 'jotai'

import { arcadeCastAtom, gridArcadeAtom } from '@/state/grid-arcade'

import { HoliArcade } from './holi-arcade'

const NEVER = () => undefined

export function ScreenArcade() {
  const on = useAtomValue(gridArcadeAtom)
  const cast = useAtomValue(arcadeCastAtom)
  if (!on) return null
  return <HoliArcade cast={cast} playing={false} onRelease={NEVER} className="max-md:hidden" />
}

import { expectTypeOf, test } from 'vitest'
import type { PickableHoli } from '@holi/shared'
import type { HoliSummary } from '../main/holis'

test('holis.list answers what the Holi picker reads', () => {
  expectTypeOf<HoliSummary>().toExtend<PickableHoli>()
})

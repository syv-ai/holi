import { expectTypeOf, test } from 'vitest'
import type { PickableHoli } from '@holi/shared'
import type { HoliContext as SchedulerHoli, HoliRuns } from '../../automations/main/scheduler'
import type { HoliContext, HoliRunArgs, Holis, HoliSummary } from '../main/holis'

test('holis.list answers what the Holi picker reads', () => {
  expectTypeOf<HoliSummary>().toExtend<PickableHoli>()
})

test('holis.context and holis.run take and answer what the scheduler sends and reads', () => {
  expectTypeOf<HoliContext>().toExtend<SchedulerHoli>()
  expectTypeOf<Parameters<HoliRuns['launch']>[2]>().toExtend<HoliRunArgs>()
  expectTypeOf<Awaited<ReturnType<Holis['run']>>>().toExtend<
    Awaited<ReturnType<HoliRuns['launch']>>
  >()
})

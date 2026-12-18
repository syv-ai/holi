import { expectTypeOf, test } from 'vitest'
import type { HabitDraft, HabitSummary } from '@holi/shared'
import type { ScheduleDraft } from '@holi/shared'
import type { ScheduleSummary } from '../main/scheduler'

test('schedules.list answers what the Habits tab reads', () => {
  expectTypeOf<ScheduleSummary>().toExtend<HabitSummary>()
})

test("a Holi's first habit is a schedule draft", () => {
  expectTypeOf<HabitDraft>().toExtend<ScheduleDraft>()
})

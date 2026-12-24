import { expectTypeOf, test } from 'vitest'
import type { HabitDraft, HabitList } from '@holi/shared'
import type { ScheduleDraft } from '@holi/shared'
import type { ScheduleList } from '../main/scheduler'

test('schedules.list answers what the Habits tab reads', () => {
  expectTypeOf<ScheduleList>().toExtend<HabitList>()
})

test("a Holi's first habit is a schedule draft", () => {
  expectTypeOf<HabitDraft>().toExtend<ScheduleDraft>()
})

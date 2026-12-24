import type { HabitDraft, HabitList } from '@holi/shared'
import { capClient, type UiCapability } from '@/plugin-api'

export const habitsCap = capClient<{
  'schedules.list': UiCapability<void, HabitList>
  'schedules.save': UiCapability<{ draft: HabitDraft }, { path: string }>
}>('schedules')

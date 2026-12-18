import type { HabitDraft, HabitSummary } from '@holi/shared'
import { capClient, type UiCapability } from '@/plugin-api'

export const habitsCap = capClient<{
  'schedules.list': UiCapability<void, HabitSummary[]>
  'schedules.save': UiCapability<{ draft: HabitDraft }, { path: string }>
}>('schedules')

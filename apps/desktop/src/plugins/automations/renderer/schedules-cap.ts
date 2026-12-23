import { capClient } from '@/plugin-api'
import type { scheduleCapabilities } from '../main/capabilities'

export type { RunRecord, ScheduleList, ScheduleSummary } from '../main/scheduler'

export const schedulesCap = capClient<ReturnType<typeof scheduleCapabilities>>('schedules')

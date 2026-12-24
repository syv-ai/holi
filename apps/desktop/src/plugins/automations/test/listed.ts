import type { ScheduleList, ScheduleSummary } from '../main/scheduler'

export async function listed(answer: Promise<ScheduleList>): Promise<ScheduleSummary[]> {
  const list = await answer
  if ('fault' in list) throw new Error(list.message)
  return list.schedules
}

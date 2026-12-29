import { capClient } from '@/plugin-api'
import type { holiCapabilities } from '../main/capabilities'

export type { HoliEdits, HoliRun, HoliSummary } from '../main/holis'
export type { DreamState } from '../main/dreams'
export type { HoliFileIssue, HoliFiles } from '../main/memory'

export const holiCap = capClient<ReturnType<typeof holiCapabilities>>('holis')

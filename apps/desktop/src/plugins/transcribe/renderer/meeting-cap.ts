import { capClient } from '@/plugin-api'
import type { meetingCapabilities } from '../main/capabilities'

export type { CardPatch } from '../main/cards'

export const meetingCap = capClient<ReturnType<typeof meetingCapabilities>>('meeting')

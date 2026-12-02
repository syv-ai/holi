/**
 * Radar's capabilities, as the renderer calls them (`../main/capabilities.ts`).
 */
import { capClient } from '@/plugin-api'
import type { RadarCapabilities } from '../main/capabilities'

export const radarCap = capClient<RadarCapabilities>('radar')

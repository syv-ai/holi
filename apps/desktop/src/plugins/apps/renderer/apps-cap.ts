import { capClient } from '@/plugin-api'
import type { AppsCapabilities } from '../main/capabilities'

export const appsCap = capClient<AppsCapabilities>('apps')

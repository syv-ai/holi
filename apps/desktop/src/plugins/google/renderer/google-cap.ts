import { capClient } from '@/plugin-api'
import type { GoogleCapabilities } from '../main/capabilities'

export const googleCap = capClient<GoogleCapabilities>('google')

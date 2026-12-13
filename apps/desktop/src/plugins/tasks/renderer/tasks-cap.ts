import { capClient } from '@/plugin-api'
import type { taskCapabilities } from '../main/capabilities'

export const tasksCap = capClient<ReturnType<typeof taskCapabilities>>('tasks')

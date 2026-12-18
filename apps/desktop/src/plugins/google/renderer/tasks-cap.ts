import type { TaskCreateDraft } from '@holi/shared'
import { capClient, type UiCapability } from '@/plugin-api'

export const tasksCreateCap = capClient<{
  'tasks.create': UiCapability<TaskCreateDraft, { path: string }>
}>('tasks')

export const TASKS_CREATE = 'tasks.create'

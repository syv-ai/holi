import { isBoardTaskPath } from '@holi/shared'
import { capClient, type RendererPlugin } from '@/plugin-api'
import type { PathClaim } from '@/plugin-api/types'
import type { taskCapabilities } from '../main/capabilities'
import { TASKS_INFO } from '../info'

const tasksCap = capClient<ReturnType<typeof taskCapabilities>>('tasks')

const TASK_CLAIM: PathClaim = {
  match: isBoardTaskPath,
  create: {
    id: 'task',
    label: 'New task',
    placeholder: 'Task title',
    asksName: true,
    run: async ({ remote, parent, name }) =>
      (await tasksCap.create(remote, { title: name, status: 'todo', folder: parent })).path,
  },
}

export const tasksRenderer: RendererPlugin = {
  info: TASKS_INFO,
  claims: [TASK_CLAIM],
}

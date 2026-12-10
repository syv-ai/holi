import { taskClaim } from '@holi/shared'
import { localDate } from '@holi/shared'
import type { MainPlugin } from '../../../main/plugin-api'
import { TASKS_INFO } from '../info'
import { archiveDone } from './archive-done'
import { taskCapabilities, TASKS_NAMESPACES } from './capabilities'
import { startReminders } from './reminders/start'
import { tasksSeed } from './seed'
import { startTaskTriggers } from './triggers'

export const tasksMain: MainPlugin = {
  info: TASKS_INFO,
  seed: tasksSeed,
  claims: [taskClaim],
  transforms: [{ name: 'archive-done', run: (root, staged) => archiveDone(root, staged) }],
  activate(ctx) {
    ctx.register(TASKS_NAMESPACES, taskCapabilities({ today: () => localDate(new Date()) }))
    return startTaskTriggers(ctx)
  },
  background: { why: 'Holi stays open for reminders', start: startReminders },
}

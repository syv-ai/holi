import type { AppCtx } from '../../../../main/plugin-api'
import { notificationsFor } from './notifications'
import type { RemindersEvent } from './types'

export function createNotifier(ctx: Pick<AppCtx, 'notify' | 'open'>): {
  fire(event: RemindersEvent): void
} {
  return {
    fire(event) {
      for (const spec of notificationsFor(event)) {
        const task = spec.task
        ctx.notify({
          title: spec.title,
          body: spec.body,
          ...(task === undefined ? {} : { onClick: () => ctx.open(task.remote, task.path) }),
        })
      }
    },
  }
}

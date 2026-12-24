import type { AppCtx } from '../../../../main/plugin-api'
import { notificationsFor } from './notifications'
import type { ReminderFire, RemindersEvent } from './types'

export class RemindersNotShownError extends Error {
  constructor(
    readonly fires: readonly ReminderFire[],
    cause: unknown,
  ) {
    super(`${fires.length} reminders not shown: ${String(cause)}`, { cause })
  }
}

export function createNotifier(ctx: Pick<AppCtx, 'notify' | 'open'>): {
  fire(event: RemindersEvent): void
} {
  return {
    fire(event) {
      const notShown: ReminderFire[] = []
      let cause: unknown
      for (const spec of notificationsFor(event)) {
        const task = spec.task
        try {
          ctx.notify({
            title: spec.title,
            body: spec.body,
            ...(task === undefined ? {} : { onClick: () => ctx.open(task.remote, task.path) }),
          })
        } catch (error) {
          cause ??= error
          notShown.push(...spec.fires)
        }
      }
      if (notShown.length > 0) throw new RemindersNotShownError(notShown, cause)
    },
  }
}

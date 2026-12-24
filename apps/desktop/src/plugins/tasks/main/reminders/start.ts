import type { AppCtx, Disposer } from '../../../../main/plugin-api'
import { createReminderCorpus } from './corpus'
import { createNotifier } from './notify'
import { createDeliveredLog, createReminderRuntime } from './runtime'

export function startReminders(ctx: AppCtx): Disposer {
  const log = (message: string): void => console.warn(`[reminders] ${message}`)
  const corpus = createReminderCorpus(ctx, log)
  const reminders = createReminderRuntime({
    corpus,
    notifier: createNotifier(ctx),
    delivered: createDeliveredLog(corpus.rootFor),
    viewerLogin: ctx.viewerLogin,
    log,
  })
  reminders.start()
  return () => {
    reminders.close()
    corpus.close()
  }
}

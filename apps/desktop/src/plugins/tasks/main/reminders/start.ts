import type { AppCtx, Disposer } from '../../../../main/plugin-api'
import { createReminderCorpus } from './corpus'
import { createNotifier } from './notify'
import { createDeliveredLog, createReminderRuntime } from './runtime'

export function startReminders(ctx: AppCtx): Disposer {
  const corpus = createReminderCorpus(ctx)
  const reminders = createReminderRuntime({
    corpus,
    notifier: createNotifier(ctx),
    delivered: createDeliveredLog(corpus.rootFor),
    viewerLogin: ctx.viewerLogin,
  })
  reminders.start()
  return () => reminders.close()
}

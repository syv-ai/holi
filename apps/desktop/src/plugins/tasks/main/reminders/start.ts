import { snapshotTasks } from '@holi/shared'
import type { AppCtx, Disposer } from '../../../../main/plugin-api'
import { readVaultStatuses } from '../../../../main/plugin-api'
import { createNotifier } from './notify'
import { createDeliveredLog, createReminderRuntime } from './runtime'
import type { VaultTasks } from './sweep'

export function startReminders(ctx: AppCtx): Disposer {
  const clonePaths = new Map<string, string>()
  const corpus = {
    async all(): Promise<VaultTasks[]> {
      const vaults = await ctx.vaults()
      clonePaths.clear()
      for (const v of vaults) clonePaths.set(v.remote, v.root)
      const scans = await Promise.all(
        vaults.map(async (v) => {
          const snapshot = await ctx.scan(v.root).catch(() => null)
          if (!snapshot) return null
          const statuses = await readVaultStatuses(v.root, { failOnReadError: true }).catch(
            () => null,
          )
          return { remote: v.remote, tasks: snapshotTasks(snapshot).items, statuses }
        }),
      )
      return scans.flatMap((v) => (v === null ? [] : [v]))
    },
  }
  const reminders = createReminderRuntime({
    corpus,
    notifier: createNotifier(ctx),
    delivered: createDeliveredLog((remote) => clonePaths.get(remote) ?? null),
    viewerLogin: ctx.viewerLogin,
  })
  reminders.start()
  return () => reminders.close()
}

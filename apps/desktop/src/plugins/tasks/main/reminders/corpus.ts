import { snapshotTasks } from '@holi/shared'
import { readVaultStatuses, type AppCtx } from '../../../../main/plugin-api'
import { createReads, StillReadingError } from './reads'
import type { VaultTasks } from './sweep'

export interface ReminderCorpus {
  all(): Promise<VaultTasks[]>
  rootFor(remote: string): string | null
  close(): void
}

type Listed = Awaited<ReturnType<AppCtx['vaults']>>

export function createReminderCorpus(
  ctx: Pick<AppCtx, 'vaults' | 'scan'>,
  log: (message: string) => void,
): ReminderCorpus {
  const roots = new Map<string, string>()
  const lists = createReads<Listed>()
  const scans = createReads<VaultTasks>()

  async function readTasks(remote: string, root: string): Promise<VaultTasks> {
    const snapshot = await ctx.scan(root)
    const statuses = await readVaultStatuses(root, { failOnReadError: true }).catch(() => null)
    return { remote, tasks: snapshotTasks(snapshot).items, statuses }
  }

  return {
    async all() {
      const vaults = await lists.read('the list of vaults', () => ctx.vaults())
      roots.clear()
      for (const v of vaults) roots.set(v.remote, v.root)
      scans.keepOnly(new Set(roots.values()))
      const read = await Promise.all(
        vaults.map((v) =>
          scans
            .read(v.root, () => readTasks(v.remote, v.root))
            .catch((error: unknown) => {
              if (error instanceof StillReadingError) log(error.message)
              return null
            }),
        ),
      )
      return read.flatMap((v) => (v === null ? [] : [v]))
    },
    rootFor: (remote) => roots.get(remote) ?? null,
    close() {
      lists.close()
      scans.close()
    },
  }
}

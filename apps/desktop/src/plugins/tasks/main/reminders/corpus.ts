import { snapshotTasks } from '@holi/shared'
import { readVaultStatuses, type AppCtx } from '../../../../main/plugin-api'
import { createReads, type Reads } from './reads'
import type { VaultTasks } from './sweep'

export interface ReminderCorpus {
  read(found: (vault: VaultTasks) => void): Promise<void>
  rootFor(remote: string): string | null
}

type Listed = Awaited<ReturnType<AppCtx['vaults']>>

export function createReminderCorpus(ctx: Pick<AppCtx, 'vaults' | 'scan'>): ReminderCorpus {
  const lists = createReads<Listed>()
  const known = new Map<string, { root: string; reads: Reads<VaultTasks> }>()

  async function readTasks(remote: string, root: string): Promise<VaultTasks> {
    const snapshot = await ctx.scan(root)
    const statuses = await readVaultStatuses(root, { failOnReadError: true }).catch(() => null)
    return { remote, tasks: snapshotTasks(snapshot).items, statuses }
  }

  return {
    async read(found) {
      const listed = await lists.newest(() => ctx.vaults())
      if (listed === null) return
      const remotes = new Set(listed.map((v) => v.remote))
      for (const remote of known.keys()) if (!remotes.has(remote)) known.delete(remote)
      await Promise.all(
        listed.map(async ({ remote, root }) => {
          const reads = known.get(remote)?.reads ?? createReads<VaultTasks>()
          known.set(remote, { root, reads })
          const vault = await reads.newest(() => readTasks(remote, root)).catch(() => null)
          if (vault !== null && known.get(remote)?.reads === reads) found(vault)
        }),
      )
    },
    rootFor: (remote) => known.get(remote)?.root ?? null,
  }
}

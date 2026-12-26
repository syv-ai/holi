import { shippedStatus, updateShipped, type UpdateReport } from './update'
import type { SeedContribution } from './types'

export interface UpdateOnOpenDeps {
  root: string
  release: string
  caughtUp(): Promise<boolean>
  stillOpen(): boolean
  wanted(): Promise<boolean>
  contributions(): Promise<readonly SeedContribution[]>
  exclusive<T>(job: () => Promise<T>): Promise<T>
}

export async function updateOnOpen(deps: UpdateOnOpenDeps): Promise<UpdateReport | null> {
  if (!(await deps.caughtUp()) || !deps.stillOpen()) return null
  if (!(await deps.wanted())) return null
  return deps.exclusive(async () => {
    if (!deps.stillOpen()) return null
    const contributions = await deps.contributions()
    const { pending } = await shippedStatus(deps.root, contributions)
    if (pending.length === 0 || !deps.stillOpen()) return null
    return updateShipped(deps.root, contributions, { release: deps.release, only: pending })
  })
}

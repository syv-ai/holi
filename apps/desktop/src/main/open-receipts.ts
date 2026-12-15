import { CapabilityError } from './capabilities/error'

interface PendingOpen {
  owner: object
  current: () => boolean
  finish: (error?: Error) => void
}

export function createOpenReceipts() {
  const pending = new Map<string, PendingOpen>()
  const stale = () =>
    new CapabilityError('FORBIDDEN', 'The requested vault is no longer displayed.')

  return {
    request(id: string, owner: object, current: () => boolean): Promise<void> {
      if (!current()) throw stale()
      if (pending.size >= 128 || pending.has(id))
        throw new CapabilityError('UNAVAILABLE', 'Too many pending open requests.')
      return new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer)
          pending.delete(id)
          if (error) reject(error)
          else resolve()
        }
        const timer = setTimeout(
          () =>
            finish(new CapabilityError('UNAVAILABLE', 'Holi did not open the document in time.')),
          12_000,
        )
        pending.set(id, { owner, current, finish })
      })
    },
    admit(id: string, owner: object): boolean {
      const entry = pending.get(id)
      return entry !== undefined && entry.owner === owner && entry.current()
    },
    acknowledge(owner: object, answer: unknown): void {
      if (answer === null || typeof answer !== 'object') return
      const { id, error } = answer as { id?: unknown; error?: unknown }
      if (typeof id !== 'string' || (error !== undefined && typeof error !== 'string')) return
      const entry = pending.get(id)
      if (!entry || entry.owner !== owner) return
      entry.finish(
        !entry.current()
          ? stale()
          : typeof error === 'string'
            ? new CapabilityError('UNAVAILABLE', error)
            : undefined,
      )
    },
    invalidate(): void {
      for (const entry of pending.values()) if (!entry.current()) entry.finish(stale())
    },
    close(owner: object): void {
      for (const entry of pending.values())
        if (entry.owner === owner)
          entry.finish(new CapabilityError('UNAVAILABLE', 'The Holi window closed.'))
    },
  }
}

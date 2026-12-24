const UNANSWERED_AT_FULL_PACE = 10
const CHECKS_PER_READ_WHEN_STUCK = 5

export interface Reads<T> {
  newest(read: () => Promise<T>): Promise<T | null>
}

export function createReads<T>(): Reads<T> {
  let started = 0
  let answered = 0
  let skipped = 0
  let latest: { number: number; value: T } | null = null

  return {
    async newest(read) {
      const stuck = started - answered >= UNANSWERED_AT_FULL_PACE
      if (stuck && ++skipped < CHECKS_PER_READ_WHEN_STUCK) return null
      skipped = 0
      const number = ++started
      try {
        const value = await read()
        if (latest === null || latest.number < number) latest = { number, value }
        return latest.value
      } finally {
        answered = Math.max(answered, number)
      }
    },
  }
}

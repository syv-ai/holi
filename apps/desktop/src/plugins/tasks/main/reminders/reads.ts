const READ_WAIT_MS = 20_000
const CHECKS_BEFORE_RETRY = 5

interface Read<T> {
  work: Promise<T>
  settled: boolean
  checksPassed: number
  checksBeforeRetry: number
}

export class StillReadingError extends Error {}

export interface Reads<T> {
  read(key: string, start: () => Promise<T>): Promise<T>
  keepOnly(keys: ReadonlySet<string>): void
  close(): void
}

export function createReads<T>(waitMs = READ_WAIT_MS): Reads<T> {
  const held = new Map<string, Read<T>>()
  const waiting = new Set<() => void>()
  let closed = false

  function begin(start: () => Promise<T>, checksBeforeRetry: number): Read<T> {
    const read: Read<T> = {
      work: (async () => start())(),
      settled: false,
      checksPassed: 0,
      checksBeforeRetry,
    }
    const settle = (): void => {
      read.settled = true
    }
    read.work.then(settle, settle)
    return read
  }

  function wait(read: Read<T>): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        waiting.delete(done)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      waiting.add(done)
      read.work.then(done, done)
    })
  }

  return {
    async read(key, start) {
      const stillReading = (): Error => new StillReadingError(`still reading ${key}`)
      if (closed) throw stillReading()
      let current = held.get(key)
      if (current === undefined) {
        current = begin(start, CHECKS_BEFORE_RETRY)
      } else if (!current.settled) {
        current.checksPassed++
        if (current.checksPassed < current.checksBeforeRetry) throw stillReading()
        current = begin(start, current.checksBeforeRetry * 2)
      }
      held.set(key, current)
      if (!current.settled) await wait(current)
      if (closed || !current.settled) throw stillReading()
      held.delete(key)
      return current.work
    },
    keepOnly(keys) {
      for (const key of held.keys()) if (!keys.has(key)) held.delete(key)
    },
    close() {
      closed = true
      held.clear()
      for (const done of [...waiting]) done()
    },
  }
}

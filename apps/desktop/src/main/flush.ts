export interface FlushChannel {
  send(id: string): void
  onDone(cb: (id: string, error?: string) => void): () => void
  cancel?(id?: string): void
}

const FLUSH_TIMEOUT_MS = 10_000
let nextRequest = 0

export async function requestFlush(
  channel: FlushChannel,
  timeoutMs = FLUSH_TIMEOUT_MS,
): Promise<'flushed' | 'failed' | 'timeout'> {
  const id = `${Date.now()}-${++nextRequest}`
  return new Promise((resolve) => {
    const settle = (outcome: 'flushed' | 'failed' | 'timeout') => {
      clearTimeout(timer)
      stop()
      if (outcome !== 'flushed') channel.cancel?.(id)
      resolve(outcome)
    }
    const timer = setTimeout(() => settle('timeout'), timeoutMs)
    const stop = channel.onDone((ackId, error) => {
      if (ackId !== id) return
      settle(error === undefined ? 'flushed' : 'failed')
    })
    channel.send(id)
  })
}

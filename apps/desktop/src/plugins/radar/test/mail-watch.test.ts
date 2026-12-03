/**
 * Mail moving sweeps Radar's mail at once: the mailbox's history is read
 * every minute, and a sweep follows only when it moved since the last look,
 * never on the first look nor while Google does not answer.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchMail } from '../main/mail-watch'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('sweeps mail when the mailbox moved since the last look, and says a failure once', async () => {
  const answers: (string | Error)[] = [
    '10',
    '10',
    '11',
    new Error('signed out'),
    new Error('x'),
    '12',
    '12',
  ]
  const moved = vi.fn()
  const log = vi.fn()
  const stop = watchMail({
    cursor: async () => {
      const a = answers.shift()!
      if (a instanceof Error) throw a
      return a
    },
    moved,
    log,
    everyMs: 1_000,
  })
  await vi.advanceTimersByTimeAsync(0) // the first look: 10, a baseline
  expect(moved).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_000) // 10 again
  expect(moved).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_000) // 11: moved
  expect(moved).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(2_000) // two failures, said once
  expect(log).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1_000) // 12 after a failure: a new baseline
  await vi.advanceTimersByTimeAsync(1_000) // 12 again
  expect(moved).toHaveBeenCalledTimes(1)
  stop()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(answers).toEqual([])
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { startMachineClock, type MachineClock } from '../src/main/machine-clock'

afterEach(() => {
  vi.useRealTimers()
})

function gate(): { open: () => void; closed: Promise<void> } {
  let open!: () => void
  const closed = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, closed }
}

const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('startMachineClock', () => {
  it('runs the first check at start and one more each interval', async () => {
    vi.useFakeTimers()
    const check = vi.fn(async () => {})
    const clock = startMachineClock({ everyMs: 1_000, check })
    expect(check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(check).toHaveBeenCalledTimes(4)
    await clock.stop()
  })

  it('holds the first check back by the delay it is given', async () => {
    vi.useFakeTimers()
    const check = vi.fn(async () => {})
    const clock = startMachineClock({ everyMs: 1_000, firstAfterMs: 100, check })
    expect(check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(99)
    expect(check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledTimes(1)
    await clock.stop()
  })

  it('waits in stop for the check that is still running', async () => {
    const { open, closed } = gate()
    const clock = startMachineClock({ everyMs: 1_000, check: () => closed })
    let stopped = false
    const stopping = clock.stop().then(() => {
      stopped = true
    })
    await turn()
    expect(stopped).toBe(false)
    open()
    await stopping
    expect(stopped).toBe(true)
  })

  it('waits for a check that stops the clock before its first await', async () => {
    const { open, closed } = gate()
    let stopped = false
    const holder: { clock?: MachineClock } = {}
    let checks = 0
    holder.clock = startMachineClock({
      everyMs: 1_000,
      firstAfterMs: 0,
      check: async () => {
        checks++
        void holder.clock!.stop().then(() => {
          stopped = true
        })
        await closed
      },
    })
    await vi.waitFor(() => expect(checks).toBe(1))
    await turn()
    expect(stopped).toBe(false)
    open()
    await vi.waitFor(() => expect(stopped).toBe(true))
  })

  it('starts no check after stop, the delayed first one included', async () => {
    vi.useFakeTimers()
    const check = vi.fn(async () => {})
    const clock = startMachineClock({ everyMs: 1_000, firstAfterMs: 100, check })
    await clock.stop()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(check).not.toHaveBeenCalled()
  })
})

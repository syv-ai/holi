import { useForegroundRefresh } from '../renderer/foreground-refresh'
import { act, render } from '@/test/render'
import { afterEach, expect, it, vi } from 'vitest'

function Harness({
  enabled,
  refresh,
}: {
  enabled: boolean
  refresh: (signal: AbortSignal) => Promise<number | undefined>
}) {
  useForegroundRefresh(enabled, refresh)
  return null
}

afterEach(() => {
  vi.useRealTimers()
})

it('refreshes only while enabled and visible, then waits after completion', async () => {
  vi.useFakeTimers()
  const refresh = vi.fn(async () => undefined)
  const view = render(<Harness enabled refresh={refresh} />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(refresh).toHaveBeenCalledTimes(1)

  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120_000)
  })
  expect(refresh).toHaveBeenCalledTimes(1)

  view.rerender(<Harness enabled={false} refresh={refresh} />)
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120_000)
  })
  expect(refresh).toHaveBeenCalledTimes(1)
})

it('retains the provider cooldown when the view is hidden and shown again', async () => {
  vi.useFakeTimers()
  const refresh = vi.fn(async () => 120_000)
  const view = render(<Harness enabled refresh={refresh} />)
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(refresh).toHaveBeenCalledTimes(1)
  view.rerender(<Harness enabled={false} refresh={refresh} />)
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  view.rerender(<Harness enabled refresh={refresh} />)
  await act(() => vi.advanceTimersByTimeAsync(89_999))
  expect(refresh).toHaveBeenCalledTimes(1)
  await act(() => vi.advanceTimersByTimeAsync(1))
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('invalidates an in-progress round when the view is hidden', async () => {
  vi.useFakeTimers()
  let signal: AbortSignal | undefined
  const refresh = (current: AbortSignal) => {
    signal = current
    return new Promise<undefined>((resolve) => {
      current.addEventListener('abort', () => resolve(undefined), { once: true })
    })
  }
  const view = render(<Harness enabled refresh={refresh} />)
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(signal?.aborted).toBe(false)
  view.rerender(<Harness enabled={false} refresh={refresh} />)
  expect(signal?.aborted).toBe(true)
})

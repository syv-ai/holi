import { useForegroundRefresh } from '../renderer/foreground-refresh'
import { act, render } from '@/test/render'
import { afterEach, expect, it, vi } from 'vitest'

function Harness({
  enabled,
  refresh,
}: {
  enabled: boolean
  refresh: () => Promise<number | undefined>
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

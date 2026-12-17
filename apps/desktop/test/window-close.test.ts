import { describe, expect, it, vi } from 'vitest'
import { prepareWindowClose } from '../src/main/window-close'

describe('prepareWindowClose', () => {
  it('coalesces requests and closes after preparation succeeds', async () => {
    let resolve!: (value: 'flushed' | 'failed' | 'timeout') => void
    const request = vi.fn(
      () =>
        new Promise<'flushed' | 'failed' | 'timeout'>((done) => {
          resolve = done
        }),
    )
    const close = vi.fn()
    const guard = prepareWindowClose({
      isQuitting: () => false,
      isDestroyed: () => false,
      request,
      close,
      showFailure: vi.fn(),
    })
    const event = { preventDefault: vi.fn() }
    guard(event)
    guard(event)
    expect(request).toHaveBeenCalledTimes(1)
    resolve('flushed')
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  })

  it('keeps the window open on failure and permits retry', async () => {
    const request = vi.fn().mockResolvedValueOnce('failed').mockResolvedValueOnce('flushed')
    const close = vi.fn()
    const showFailure = vi.fn()
    const guard = prepareWindowClose({
      isQuitting: () => false,
      isDestroyed: () => false,
      request,
      close,
      showFailure,
    })
    guard({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(showFailure).toHaveBeenCalledWith('failed'))
    guard({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  })

  it('allows quit and ignores a stale successful completion after destruction', async () => {
    let resolve!: (value: 'flushed' | 'failed' | 'timeout') => void
    let quitting = true
    let destroyed = false
    const close = vi.fn()
    const guard = prepareWindowClose({
      isQuitting: () => quitting,
      isDestroyed: () => destroyed,
      request: () =>
        new Promise((done) => {
          resolve = done
        }),
      close,
      showFailure: vi.fn(),
    })
    const event = { preventDefault: vi.fn() }
    guard(event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    quitting = false
    guard(event)
    destroyed = true
    resolve('flushed')
    await Promise.resolve()
    expect(close).not.toHaveBeenCalled()
  })
})

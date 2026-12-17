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

  it('closes a non-last window without requesting application quit', async () => {
    const close = vi.fn()
    const quit = vi.fn()
    const guard = prepareWindowClose({
      isQuitting: () => false,
      isDestroyed: () => false,
      request: vi.fn().mockResolvedValue('flushed'),
      close,
      lastWindow: { isLast: () => false, quit },
      showFailure: vi.fn(),
    })
    guard({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1))
    expect(quit).not.toHaveBeenCalled()
  })

  it('keeps the window open when the last-window quit is cancelled', async () => {
    const close = vi.fn()
    const quit = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const guard = prepareWindowClose({
      isQuitting: () => false,
      isDestroyed: () => false,
      request: vi.fn().mockResolvedValue('flushed'),
      close,
      lastWindow: { isLast: () => true, quit },
      showFailure: vi.fn(),
    })
    guard({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1))
    expect(close).not.toHaveBeenCalled()
    guard({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(2))
    expect(close).not.toHaveBeenCalled()
  })

  it.each(['cancelled', 'failed'])(
    'releases close preparation after a %s last-window quit',
    async (outcome) => {
      const cancel = vi.fn()
      const guard = prepareWindowClose({
        isQuitting: () => false,
        isDestroyed: () => false,
        request: async () => 'flushed',
        cancel,
        close: vi.fn(),
        lastWindow: {
          isLast: () => true,
          quit: async () => {
            if (outcome === 'failed') throw new Error('cleanup failed')
            return false
          },
        },
        showFailure: vi.fn(),
      })
      guard({ preventDefault: vi.fn() })
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    },
  )

  it('coalesces window closure while quit confirmation remains open', async () => {
    let answer!: (accepted: boolean) => void
    const request = vi.fn(async () => 'flushed' as const)
    const quit = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    const guard = prepareWindowClose({
      isQuitting: () => false,
      isDestroyed: () => false,
      request,
      close: vi.fn(),
      lastWindow: { isLast: () => true, quit },
      showFailure: vi.fn(),
    })
    guard({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce())
    guard({ preventDefault: vi.fn() })
    await Promise.resolve()
    expect(request).toHaveBeenCalledOnce()
    answer(false)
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

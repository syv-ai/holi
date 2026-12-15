import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createOpenReceipts } from '../src/main/open-receipts'
import { captureOpenPresentation } from '../src/main/open-presentation'

afterEach(() => vi.useRealTimers())

describe('open delivery receipts', () => {
  it('only confirms delivery from the requested renderer', async () => {
    const receipts = createOpenReceipts()
    const owner = {}
    const done = receipts.request('open', owner, () => true)
    receipts.acknowledge({}, { id: 'open', error: 'wrong renderer' })
    receipts.acknowledge(owner, { id: 'open' })
    await expect(done).resolves.toBeUndefined()
  })

  it('refuses an expired display lease even after returning to the same vault', async () => {
    const receipts = createOpenReceipts()
    const owner = {}
    let revision = 1
    const done = receipts.request('open', owner, () => revision === 1)
    const rejected = expect(done).rejects.toMatchObject({ code: 'FORBIDDEN' })
    revision = 3
    receipts.acknowledge(owner, { id: 'open' })
    await rejected
  })

  it('admits only a current receipt owned by the requesting renderer', async () => {
    const receipts = createOpenReceipts()
    const owner = {}
    let current = true
    const done = receipts.request('open', owner, () => current)
    expect(receipts.admit('open', {})).toBe(false)
    expect(receipts.admit('missing', owner)).toBe(false)
    expect(receipts.admit('open', owner)).toBe(true)
    current = false
    expect(receipts.admit('open', owner)).toBe(false)
    receipts.acknowledge(owner, { id: 'open', error: 'expired' })
    await expect(done).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('retires a displayed source when its window closes or its document reloads', () => {
    class Contents extends EventEmitter {
      destroyed = false
      isDestroyed() {
        return this.destroyed
      }
    }
    class Window extends EventEmitter {
      destroyed = false
      webContents = new Contents()
      isDestroyed() {
        return this.destroyed
      }
    }
    const first = new Window()
    let displayed = true
    const current = captureOpenPresentation(first as never, () => displayed)
    expect(current()).toBe(true)
    first.webContents.emit('did-navigate')
    expect(current()).toBe(false)
    const replacement = new Window()
    first.destroyed = true
    expect(current()).toBe(false)
    expect(captureOpenPresentation(replacement as never, () => displayed)()).toBe(true)
    replacement.destroyed = true
    expect(captureOpenPresentation(replacement as never, () => displayed)()).toBe(false)
  })

  it('refuses missing acknowledgements and renderer failures', async () => {
    vi.useFakeTimers()
    const receipts = createOpenReceipts()
    const owner = {}
    const missing = receipts.request('missing', owner, () => true)
    const timedOut = expect(missing).rejects.toMatchObject({ code: 'UNAVAILABLE' })
    await vi.advanceTimersByTimeAsync(12_000)
    await timedOut
    const failed = receipts.request('failed', owner, () => true)
    receipts.acknowledge(owner, { id: 'failed', error: 'File no longer exists.' })
    await expect(failed).rejects.toThrow('File no longer exists.')
  })

  it('cancels display requests on a switch or window close', async () => {
    const receipts = createOpenReceipts()
    const owner = {}
    let current = true
    const switched = receipts.request('switch', owner, () => current)
    const rejected = expect(switched).rejects.toMatchObject({ code: 'FORBIDDEN' })
    current = false
    receipts.invalidate()
    await rejected
    const closed = receipts.request('closed', owner, () => true)
    receipts.close(owner)
    await expect(closed).rejects.toThrow('closed')
  })
})

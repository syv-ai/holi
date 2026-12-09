import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const notices: FakeNotification[] = []
let throwOnShow = false

class FakeNotification extends EventEmitter {
  constructor(readonly options: { title: string; body: string }) {
    super()
    notices.push(this)
  }

  show(): void {
    if (throwOnShow) throw new Error('show failed')
  }

  close(): void {
    this.emit('close')
  }
}

vi.mock('electron', () => ({ Notification: FakeNotification }))

const { showNotification } = await import('../src/main/notifications')

describe('showNotification', () => {
  beforeEach(() => {
    notices.length = 0
    throwOnShow = false
  })

  it('replaces by key and ignores events from the superseded notice', () => {
    const oldClick = vi.fn()
    const replacementClick = vi.fn()
    const key = {}
    showNotification({ title: 'old', body: 'old', replaceKey: key, onClick: oldClick })
    const old = notices[0]
    showNotification({ title: 'new', body: 'new', replaceKey: key, onClick: replacementClick })
    const current = notices[1]

    old.emit('click')
    old.emit('close')
    current.emit('click')
    current.emit('close')

    expect(notices).toHaveLength(2)
    expect(oldClick).not.toHaveBeenCalled()
    expect(replacementClick).toHaveBeenCalledOnce()
  })

  it('retires current notices once and invokes retirement before click action', () => {
    const order: string[] = []
    showNotification({
      title: 'notice',
      body: 'body',
      onRetire: () => order.push('retire'),
      onClick: () => order.push('click'),
    })
    notices[0].emit('click')
    notices[0].emit('close')
    notices[0].emit('failed')
    expect(order).toEqual(['retire', 'click'])
  })

  it('retires when show throws', () => {
    const retired = vi.fn()
    throwOnShow = true
    expect(() => showNotification({ title: 'notice', body: 'body', onRetire: retired })).toThrow(
      'show failed',
    )
    expect(retired).toHaveBeenCalledOnce()
  })
})

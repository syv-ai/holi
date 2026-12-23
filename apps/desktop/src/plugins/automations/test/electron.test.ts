import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { onAutomationPowerChange } from '../main/electron'

describe('automation power events', () => {
  it('ignores callbacks retired by detach and keeps the replacement attached', () => {
    const monitor = new EventEmitter()
    const first: string[] = []
    const second: string[] = []
    const detachFirst = onAutomationPowerChange(monitor, (state) => first.push(state))
    const retiredSuspend = monitor.listeners('suspend')[0]!
    const retiredResume = monitor.listeners('resume')[0]!

    monitor.emit('suspend')
    detachFirst()
    const detachSecond = onAutomationPowerChange(monitor, (state) => second.push(state))
    retiredSuspend()
    retiredResume()
    monitor.emit('resume')

    expect(first).toEqual(['suspend'])
    expect(second).toEqual(['resume'])
    detachSecond()
  })
})

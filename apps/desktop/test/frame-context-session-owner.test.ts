import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { createFrameContextSessionOwner } from '../src/plugins/browser/main/frame-context-session-owner'

function fixture(preAttached = false) {
  const events = new EventEmitter()
  let attached = preAttached
  const debuggerClient = Object.assign(events, {
    isAttached: () => attached,
    attach: vi.fn(() => {
      attached = true
    }),
    detach: vi.fn(() => {
      attached = false
      events.emit('detach')
    }),
    sendCommand: vi.fn(async () => ({})),
  })
  const contents = { debugger: debuggerClient } as unknown as WebContents
  return { contents, events, debuggerClient }
}

describe('frame context session owner leases', () => {
  it('shares native state and detaches only after the final lease', async () => {
    const { contents, events, debuggerClient } = fixture()
    const firstEvents: string[] = []
    const secondEvents: string[] = []
    const firstInvalidated = vi.fn()
    const first = createFrameContextSessionOwner(
      contents,
      (method) => firstEvents.push(method),
      firstInvalidated,
    )
    const second = createFrameContextSessionOwner(
      contents,
      (method) => secondEvents.push(method),
      vi.fn(),
    )
    const lateEvents: string[] = []
    const late = createFrameContextSessionOwner(
      contents,
      (method) => lateEvents.push(method),
      vi.fn(),
    )
    try {
      await Promise.all([first.ensureReady(), second.ensureReady()])
      expect(debuggerClient.attach).toHaveBeenCalledTimes(1)
      expect(
        debuggerClient.sendCommand.mock.calls.filter(([method]) => method === 'Runtime.enable'),
      ).toHaveLength(1)
      let resolvePending!: (value: unknown) => void
      debuggerClient.sendCommand.mockImplementation((method: string) =>
        method === 'Runtime.pending'
          ? new Promise((resolve) => (resolvePending = resolve))
          : Promise.resolve({}),
      )
      const pending = first.send('Runtime.pending', {}, undefined, false)
      first.dispose()
      await expect(pending).rejects.toThrow('lease is no longer available')
      resolvePending({})
      await Promise.resolve()
      expect(firstInvalidated).toHaveBeenCalledTimes(1)
      await expect(second.send('Runtime.test', {}, undefined, false)).resolves.toEqual({})
      events.emit('message', {}, 'Target.attachedToTarget', {
        sessionId: 'live-frame',
        targetInfo: { type: 'iframe' },
      })
      events.emit(
        'message',
        {},
        'Runtime.executionContextCreated',
        { context: { id: 501, uniqueId: 'live' } },
        'live-frame',
      )
      await late.ensureReady()
      expect(lateEvents).toContain('Target.attachedToTarget')
      expect(lateEvents).toContain('Runtime.executionContextCreated')
      events.emit(
        'message',
        {},
        'Runtime.executionContextDestroyed',
        { executionContextId: 501 },
        'live-frame',
      )
      const finalEvents: string[] = []
      const final = createFrameContextSessionOwner(
        contents,
        (method) => finalEvents.push(method),
        vi.fn(),
      )
      await final.ensureReady()
      expect(finalEvents).not.toContain('Runtime.executionContextCreated')
      second.dispose()
      late.dispose()
      expect(debuggerClient.detach).not.toHaveBeenCalled()
      final.dispose()
      expect(debuggerClient.detach).toHaveBeenCalledTimes(1)
    } finally {
      first.dispose()
      second.dispose()
      late.dispose()
    }
  })

  it('refuses an unrelated debugger without detaching it', async () => {
    const { contents, debuggerClient } = fixture(true)
    const owner = createFrameContextSessionOwner(
      contents,
      () => {},
      () => {},
    )
    await expect(owner.ensureReady()).rejects.toThrow('refusing to attach')
    owner.dispose()
    expect(debuggerClient.detach).not.toHaveBeenCalled()
    expect(debuggerClient.sendCommand).not.toHaveBeenCalled()
  })
})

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
  it('resumes page debugger statements when no native probe consumer owns pauses', async () => {
    const { contents, events, debuggerClient } = fixture()
    const background = createFrameContextSessionOwner(
      contents,
      () => {},
      () => {},
      false,
    )
    try {
      await background.ensureReady()
      events.emit('message', {}, 'Debugger.paused', {})
      await vi.waitFor(() =>
        expect(debuggerClient.sendCommand).toHaveBeenCalledWith('Debugger.resume', {}),
      )
      debuggerClient.sendCommand.mockClear()
      const probe = createFrameContextSessionOwner(
        contents,
        () => {},
        () => {},
      )
      try {
        await probe.ensureReady()
        events.emit('message', {}, 'Debugger.paused', {})
        expect(debuggerClient.sendCommand).not.toHaveBeenCalledWith('Debugger.resume', {})
      } finally {
        probe.dispose()
      }
    } finally {
      background.dispose()
    }
  })

  it('resumes a held pause when its last claimant retires but a background lease remains', async () => {
    const { contents, events, debuggerClient } = fixture()
    const background = createFrameContextSessionOwner(contents, () => {}, vi.fn(), false)
    const probe = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    const secondProbe = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    await Promise.all([background.ensureReady(), probe.ensureReady(), secondProbe.ensureReady()])
    events.emit('message', {}, 'Target.attachedToTarget', {
      sessionId: 'child-session',
      targetInfo: { type: 'iframe' },
    })
    events.emit('message', {}, 'Debugger.paused', {}, 'child-session')
    events.emit('message', {}, 'Debugger.paused', {})
    expect(debuggerClient.sendCommand).not.toHaveBeenCalledWith('Debugger.resume', {})
    probe.dispose()
    expect(debuggerClient.sendCommand).not.toHaveBeenCalledWith('Debugger.resume', {})
    secondProbe.dispose()
    await vi.waitFor(() => {
      expect(debuggerClient.sendCommand).toHaveBeenCalledWith('Debugger.resume', {})
      expect(debuggerClient.sendCommand).toHaveBeenCalledWith(
        'Debugger.resume',
        {},
        'child-session',
      )
    })
    expect(debuggerClient.isAttached()).toBe(true)
    background.dispose()
  })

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

  it('retires detached-frame contexts and keeps surviving leases when one disposed lease fails', async () => {
    const { contents, events, debuggerClient } = fixture()
    const first = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    const secondEvents: string[] = []
    const second = createFrameContextSessionOwner(
      contents,
      (method) => secondEvents.push(method),
      vi.fn(),
    )
    await Promise.all([first.ensureReady(), second.ensureReady()])
    events.emit(
      'message',
      {},
      'Runtime.executionContextCreated',
      { context: { id: 501, uniqueId: 'live', auxData: { frameId: 'frame-a' } } },
      'session-a',
    )
    events.emit('message', {}, 'Page.frameDetached', { frameId: 'frame-a' }, 'session-a')
    secondEvents.length = 0
    const late = createFrameContextSessionOwner(
      contents,
      (method) => secondEvents.push(method),
      vi.fn(),
    )
    await late.ensureReady()
    expect(secondEvents).not.toContain('Runtime.executionContextCreated')
    first.dispose()
    first.fail('ignored for disposed lease')
    expect(debuggerClient.isAttached()).toBe(true)
    await expect(second.send('Runtime.test', {}, undefined, false)).resolves.toEqual({})
    second.dispose()
    late.dispose()
  })

  it('isolates failed consumer commands to their lease, including late failures', async () => {
    const { contents, debuggerClient } = fixture()
    const first = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    const second = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    await Promise.all([first.ensureReady(), second.ensureReady()])
    let rejectCommand!: (error: Error) => void
    debuggerClient.sendCommand.mockImplementation((method: string) =>
      method === 'Runtime.delayed'
        ? new Promise((_resolve, reject) => (rejectCommand = reject))
        : Promise.resolve({}),
    )
    const commandFailure = new Error('consumer command failed')
    const pending = first.send('Runtime.delayed')
    rejectCommand(commandFailure)
    await expect(pending).rejects.toThrow('consumer command failed')
    expect(first.terminal).toBe(true)
    expect(second.terminal).toBe(false)
    await expect(second.send('Runtime.healthy')).resolves.toEqual({})

    const third = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    await third.ensureReady()
    let rejectLate!: (error: Error) => void
    debuggerClient.sendCommand.mockImplementation((method: string) =>
      method === 'Runtime.late'
        ? new Promise((_resolve, reject) => (rejectLate = reject))
        : Promise.resolve({}),
    )
    const latePending = third.send('Runtime.late')
    third.dispose()
    await expect(latePending).rejects.toThrow('lease is no longer available')
    rejectLate(new Error('late consumer failure'))
    await Promise.resolve()
    expect(second.terminal).toBe(false)
    await expect(second.send('Runtime.stillHealthy')).resolves.toEqual({})
    second.dispose()
  })

  it('retires a failed probe lease without stopping background document handling', async () => {
    const { contents, events, debuggerClient } = fixture()
    const probe = createFrameContextSessionOwner(
      contents,
      () => {},
      () => {},
    )
    const background = createFrameContextSessionOwner(
      contents,
      () => {},
      () => {},
      false,
    )
    try {
      await Promise.all([probe.ensureReady(), background.ensureReady()])
      probe.fail('native identity could not be established')
      await expect(background.send('Runtime.test', {}, undefined, false)).resolves.toEqual({})
      events.emit('message', {}, 'Debugger.paused', {})
      await vi.waitFor(() =>
        expect(debuggerClient.sendCommand).toHaveBeenCalledWith('Debugger.resume', {}),
      )
    } finally {
      probe.dispose()
      background.dispose()
    }
  })

  it('settles an owner run when the native debugger becomes terminal', async () => {
    const { contents, debuggerClient } = fixture()
    const owner = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    await owner.ensureReady()
    let rejectNative!: (reason: Error) => void
    const never = new Promise<never>((_resolve, reject) => {
      rejectNative = reject
    })
    const pending = owner.run(never)
    debuggerClient.detach()
    await expect(pending).rejects.toThrow('no longer available')
    rejectNative(new Error('late native rejection'))
    owner.dispose()
    expect(debuggerClient.isAttached()).toBe(false)
  })

  it('invalidates every lease when the native debugger detaches', async () => {
    const { contents, debuggerClient } = fixture()
    const first = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    const second = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    await Promise.all([first.ensureReady(), second.ensureReady()])
    const firstPending = first.run(new Promise(() => {}))
    const secondPending = second.run(new Promise(() => {}))
    debuggerClient.detach()
    await expect(firstPending).rejects.toThrow('no longer available')
    await expect(secondPending).rejects.toThrow('no longer available')
    first.dispose()
    second.dispose()
  })

  it('consumes and rejects work submitted through a disposed lease', async () => {
    const { contents } = fixture()
    const owner = createFrameContextSessionOwner(contents, () => {}, vi.fn())
    owner.dispose()
    const work = Promise.reject(new Error('late work failure'))
    await expect(owner.run(work)).rejects.toThrow('frame addressing lease is no longer available')
    await Promise.resolve()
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

import { describe, expect, it, vi } from 'vitest'
import { createOwnedProcesses } from '../scripts/owned-processes.mjs'
import { connectUpgradeInspector } from '../scripts/upgrade-inspector.mjs'

class InspectorSocket extends EventTarget {
  static instance: InspectorSocket
  static protocolError = { code: -32602, message: 'sensitive protocol sentinel' }
  static firstPauseReason = 'Break on start'
  readyState = 0
  sent: { id: number; method: string; params: Record<string, unknown> }[] = []

  constructor() {
    super()
    InspectorSocket.instance = this
    queueMicrotask(() => {
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
    })
  }

  send(text: string) {
    const command = JSON.parse(text)
    this.sent.push(command)
    queueMicrotask(() => this.reply(command))
  }

  close() {
    this.readyState = 3
    this.dispatchEvent(new Event('close'))
  }

  emit(method: string, params: Record<string, unknown> = {}) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method, params }) }))
  }

  private reply(command: { id: number; method: string }) {
    if (command.method === 'Runtime.runIfWaitingForDebugger') {
      this.emit('Debugger.scriptParsed', {
        scriptId: 'entry-script',
        executionContextId: 7,
        url: 'file:///owned-app/entry.cjs',
      })
      this.emit('Debugger.scriptParsed', {
        scriptId: 'other-script',
        executionContextId: 99,
        url: 'file:///owned-app/other.cjs',
      })
      this.emit('Debugger.paused', {
        reason: InspectorSocket.firstPauseReason,
        callFrames: [{ callFrameId: 'frame', url: '', location: { scriptId: 'entry-script' } }],
      })
    }
    const error = command.method === 'Runtime.evaluate' ? InspectorSocket.protocolError : undefined
    const result =
      command.method === 'Debugger.evaluateOnCallFrame'
        ? { result: { value: true } }
        : command.method === 'Debugger.setBreakpointByUrl'
          ? { breakpointId: 'production-breakpoint', locations: [] }
          : {}
    this.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify(error ? { id: command.id, error } : { id: command.id, result }),
      }),
    )
  }
}

describe('upgrade inspector diagnostics', () => {
  it.each([
    ['Cannot find default execution context', 'default-context-missing'],
    ['Execution was terminated', 'execution-terminated'],
    ['Promise was collected', 'promise-collected'],
    ['Tearing down inspector/session/context', 'inspector-teardown'],
    ["Object couldn't be returned by value", 'value-unserializable'],
    ['Object reference chain is too long', 'value-too-deep'],
  ])('classifies pinned V8 error %s without exposing its message', async (message, kind) => {
    vi.stubGlobal('WebSocket', InspectorSocket)
    InspectorSocket.protocolError = { code: -32000, message }
    const record = {
      output: 'Debugger listening on ws://127.0.0.1:1234/devtools/page/1',
      child: { exitCode: null, signalCode: null },
      exited: new Promise(() => {}),
    }
    let inspector: Awaited<ReturnType<typeof connectUpgradeInspector>> | undefined
    try {
      inspector = await connectUpgradeInspector(record, { timeoutMs: 1000 })
      await inspector.resume()
      const error = await inspector.evaluate('sentinel').catch((reason) => reason)
      expect(error.details).toMatchObject({
        method: 'Runtime.evaluate',
        code: -32000,
        kind,
        observations: { entryContextId: 7 },
      })
      expect(JSON.stringify(error)).not.toContain(message)
    } finally {
      inspector?.close()
      InspectorSocket.protocolError = { code: -32602, message: 'sensitive protocol sentinel' }
      vi.unstubAllGlobals()
    }
  })

  it('redacts protocol messages and reports only destruction of the captured entry context', async () => {
    vi.stubGlobal('WebSocket', InspectorSocket)
    const record = {
      output: 'Debugger listening on ws://127.0.0.1:1234/devtools/page/1',
      child: { exitCode: null, signalCode: null },
      exited: new Promise(() => {}),
    }
    try {
      const inspector = await connectUpgradeInspector(record, { timeoutMs: 1000 })
      expect(inspector.frame.url).toBe('file:///owned-app/entry.cjs')
      await inspector.resume()
      InspectorSocket.instance.emit('Runtime.executionContextDestroyed', { executionContextId: 99 })
      await expect(inspector.evaluate('sentinel')).rejects.toMatchObject({
        details: {
          method: 'Runtime.evaluate',
          kind: 'protocol-error',
          observations: { entryContextDestroyed: false },
        },
      })
      const error = await inspector.evaluate('sentinel').catch((reason) => reason)
      expect(JSON.stringify(error)).not.toContain('sensitive protocol sentinel')
      InspectorSocket.instance.emit('Runtime.executionContextDestroyed', { executionContextId: 7 })
      InspectorSocket.instance.emit('Inspector.targetCrashed')
      InspectorSocket.instance.emit('Target.detachedFromTarget')
      InspectorSocket.instance.emit('Runtime.executionContextsCleared')
      record.child.exitCode = 17
      record.child.signalCode = null
      const refreshed = await inspector.evaluate('sentinel').catch((reason) => reason)
      expect(refreshed.details.observations.childExit).toEqual({ code: 17, signal: null })
      InspectorSocket.instance.close()
      const disconnected = await inspector.evaluate('sentinel').catch((reason) => reason)
      expect(disconnected.details.observations).toMatchObject({
        entryContextDestroyed: true,
        contextsCleared: true,
        targetCrashed: true,
        targetDetached: true,
        debuggerDisconnected: true,
        childExit: { code: 17, signal: null },
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps a signal exit observed from record.exited when disposal wins the socket-close race', async () => {
    vi.stubGlobal('WebSocket', InspectorSocket)
    let resolveExit!: (exit: { code: number | null; signal: string | null }) => void
    const record = {
      output: 'Debugger listening on ws://127.0.0.1:1234/devtools/page/1',
      child: { exitCode: null, signalCode: null },
      exited: new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        resolveExit = resolve
      }),
    }
    try {
      const inspector = await connectUpgradeInspector(record, { timeoutMs: 1000 })
      record.child.signalCode = 'SIGTERM'
      resolveExit({ code: null, signal: 'SIGTERM' })
      await record.exited
      await new Promise((resolve) => setTimeout(resolve, 0))
      const error = await inspector.evaluate('sentinel').catch((reason) => reason)
      expect(error.details.observations.childExit).toEqual({ code: null, signal: 'SIGTERM' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps awaited promises alive while garbage collection runs', async () => {
    const owned = createOwnedProcesses()
    const record = owned.start(process.execPath, [
      '--expose-gc',
      '--inspect-brk=127.0.0.1:0',
      '-e',
      'setInterval(() => global.gc(), 10)',
    ])
    let inspector: Awaited<ReturnType<typeof connectUpgradeInspector>> | undefined
    const expression = 'new Promise(() => {})'
    try {
      inspector = await connectUpgradeInspector(record, { timeoutMs: 1500 })
      await inspector.resume()
      await expect(inspector.evaluate(expression)).rejects.toMatchObject({
        details: {
          method: 'Runtime.evaluate',
          kind: 'timeout',
          timeoutMs: 1500,
          observations: expect.objectContaining({
            entryContextDestroyed: false,
            childExit: null,
          }),
        },
        message: expect.not.stringContaining(expression),
      })
    } finally {
      await owned.stop(record)
      inspector?.close()
      await record.exited
      expect(owned.remainingPids).toEqual([])
    }
  }, 10_000)
})

describe('upgrade inspector entry transition', () => {
  const entry = 'file:///owned-app/production.cjs'

  async function connected(signal?: AbortSignal, timeoutMs = 1000) {
    vi.stubGlobal('WebSocket', InspectorSocket)
    return connectUpgradeInspector(
      {
        output: 'Debugger listening on ws://127.0.0.1:1234/devtools/page/1',
        child: { exitCode: null, signalCode: null },
        exited: new Promise(() => {}),
      },
      { signal, timeoutMs },
    )
  }

  async function resumed(socket: InspectorSocket) {
    await vi.waitFor(() => {
      expect(socket.sent.some((item) => item.method === 'Debugger.resume')).toBe(true)
    })
  }

  function arrival(socket: InspectorSocket, url = entry) {
    socket.emit('Debugger.scriptParsed', {
      scriptId: 'production-script',
      executionContextId: 23,
      url,
    })
    socket.emit('Debugger.paused', {
      reason: 'other',
      callFrames: [
        {
          callFrameId: 'production-frame',
          url: entry,
          location: { scriptId: 'production-script' },
        },
      ],
    })
  }

  it('retains the break-on-start guard on the initial pause', async () => {
    InspectorSocket.firstPauseReason = 'other'
    try {
      await expect(connected()).rejects.toThrow()
      expect(InspectorSocket.instance.sent.some((item) => item.method === 'Debugger.resume')).toBe(
        false,
      )
    } finally {
      InspectorSocket.instance.close()
      InspectorSocket.firstPauseReason = 'Break on start'
      vi.unstubAllGlobals()
    }
  })

  it('does not resume bootstrap when cancelled before the transition', async () => {
    const controller = new AbortController()
    const inspector = await connected(controller.signal)
    const socket = InspectorSocket.instance
    try {
      controller.abort()
      await expect(inspector.moveToEntry(entry)).rejects.toThrow()
      expect(socket.sent.some((item) => item.method === 'Debugger.resume')).toBe(false)
      expect(socket.readyState).toBe(1)
    } finally {
      inspector.close()
      vi.unstubAllGlobals()
    }
  })

  it('waits for the actual second pause and uses its script identity and context', async () => {
    const inspector = await connected()
    const socket = InspectorSocket.instance
    try {
      let complete = false
      const moving = inspector.moveToEntry(entry).then(() => {
        complete = true
      })
      await resumed(socket)
      expect(complete).toBe(false)
      expect(
        socket.sent.find((item) => item.method === 'Debugger.setBreakpointByUrl')?.params,
      ).toMatchObject({ url: entry, lineNumber: 0 })
      arrival(socket)
      await moving
      expect(inspector.frame.url).toBe(entry)
      expect(socket.sent.filter((item) => item.method === 'Debugger.resume')).toHaveLength(1)
      expect(socket.sent.some((item) => item.method === 'Debugger.removeBreakpoint')).toBe(true)
      await inspector.evaluate('true')
      expect(socket.sent.at(-1)?.params.callFrameId).toBe('production-frame')
      await inspector.resume()
      const error = await inspector.evaluate('sentinel').catch((reason) => reason)
      expect(error.details.observations.entryContextId).toBe(23)
    } finally {
      inspector.close()
      vi.unstubAllGlobals()
    }
  })

  it('refuses a second pause whose parsed script is foreign despite a claimed frame URL', async () => {
    const inspector = await connected()
    const socket = InspectorSocket.instance
    try {
      const moving = inspector.moveToEntry(entry)
      const refused = expect(moving).rejects.toThrow()
      await resumed(socket)
      arrival(socket, 'file:///foreign/production.cjs')
      await refused
      expect(socket.sent.filter((item) => item.method === 'Debugger.resume')).toHaveLength(1)
      await expect(inspector.resume()).rejects.toThrow()
    } finally {
      inspector.close()
      vi.unstubAllGlobals()
    }
  })

  it.each(['deadline', 'cancel'] as const)('fails closed on transition %s', async (mode) => {
    const controller = new AbortController()
    const inspector = await connected(controller.signal, 100)
    const socket = InspectorSocket.instance
    try {
      const moving = inspector.moveToEntry(entry)
      const refused = expect(moving).rejects.toThrow()
      await resumed(socket)
      if (mode === 'cancel') controller.abort()
      await refused
      expect(socket.sent.filter((item) => item.method === 'Debugger.resume')).toHaveLength(1)
      expect(socket.readyState).toBe(1)
      await expect(inspector.resume()).rejects.toThrow()
    } finally {
      inspector.close()
      vi.unstubAllGlobals()
    }
  })
})

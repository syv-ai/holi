/**
 * The application log (docs/features/status-bar.md): everything Holi prints,
 * kept raw in a bounded ring for the bottom panel's Logs tab, scrubbed of
 * credentials as it is written.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  captureConsole,
  createAppLog,
  formatAppLogDiagnostic,
  rendererLevel,
} from '../src/main/logs/app-log'

const AT = '2026-10-24T10:00:00.000Z'

describe('app log', () => {
  it('splits a line into its scope, its first line and the rest', () => {
    const log = createAppLog({ now: () => AT })
    log.write({
      level: 'error',
      source: 'main',
      text: '[router] post-write rescan: Error: boom\n    at rescan (router.ts:1)',
    })
    log.write({ level: 'info', source: 'renderer', text: 'plain line' })
    expect(log.entries()).toEqual([
      {
        id: 1,
        at: AT,
        level: 'error',
        source: 'main',
        scope: 'router',
        message: 'post-write rescan: Error: boom',
        detail: '    at rescan (router.ts:1)',
      },
      { id: 2, at: AT, level: 'info', source: 'renderer', message: 'plain line' },
    ])
  })

  it('scrubs credentials and skips blank lines', () => {
    const log = createAppLog()
    log.write({
      level: 'warn',
      source: 'main',
      text: 'push https://x-access-token:ghs_abcdefghijklmnopqrstuvwx@github.com/o/r failed',
    })
    log.write({ level: 'info', source: 'main', text: '   \n  ' })
    const [only, ...rest] = log.entries()
    expect(rest).toEqual([])
    expect(only?.message).not.toContain('ghs_')
    expect(only?.message).toContain('***@github.com')
  })

  it('drops the oldest past its capacity, and ids keep counting', () => {
    const log = createAppLog({ capacity: 2 })
    for (let i = 1; i <= 4; i++) log.write({ level: 'info', source: 'main', text: `line ${i}` })
    expect(log.entries().map((e) => [e.id, e.message])).toEqual([
      [3, 'line 3'],
      [4, 'line 4'],
    ])
    log.clear()
    expect(log.entries()).toEqual([])
  })

  it('pushes each line as it is kept, and a failing push does not throw', () => {
    const pushed: string[] = []
    const log = createAppLog({ onEntry: (e) => pushed.push(e.message) })
    log.write({ level: 'info', source: 'main', text: 'one' })
    expect(pushed).toEqual(['one'])
    const broken = createAppLog({
      onEntry: () => {
        throw new Error('window gone')
      },
    })
    expect(() => broken.write({ level: 'info', source: 'main', text: 'two' })).not.toThrow()
  })

  it('reads the window console levels', () => {
    expect(rendererLevel('warning')).toBe('warn')
    expect(rendererLevel('error')).toBe('error')
    expect(rendererLevel('debug')).toBe('debug')
  })
})

describe('console capture', () => {
  function fakeConsole() {
    return { debug: vi.fn(), log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  }

  it('still prints original arguments with the original binding and undoes', () => {
    const target = fakeConsole()
    const originalArgs = ['[vaults] could not push %s:', 'o/r', new Error('offline')]
    let forwarded: { receiver: unknown; args: unknown[] } | undefined
    target.error = function (this: unknown, ...args: unknown[]) {
      forwarded = { receiver: this, args }
    } as typeof target.error
    const printed = target.error
    const log = createAppLog()
    const undo = captureConsole(log, target)
    target.error(...originalArgs)
    target.log('started')
    expect(forwarded).toEqual({ receiver: target, args: originalArgs })
    expect(log.entries().map((e) => [e.level, e.scope, e.message])).toEqual([
      ['error', 'vaults', 'could not push o/r: Error: offline'],
      ['info', undefined, 'started'],
    ])
    undo()
    expect(target.error).toBe(printed)
  })

  it('keeps nested aggregate and causal errors past a large ancestor stack', () => {
    const previousLimit = Error.stackTraceLimit
    Error.stackTraceLimit = 1000
    const makeOuter = (depth: number): Error =>
      depth === 0
        ? new Error('outer', {
            cause: new AggregateError(
              [new Error('sibling diagnostic'), new Error('leaf diagnostic')],
              'nested',
            ),
          })
        : makeOuter(depth - 1)
    const outer = makeOuter(500)
    Error.stackTraceLimit = previousLimit
    const target = fakeConsole()
    const log = createAppLog()
    captureConsole(log, target)

    target.error(outer)

    const output = log
      .entries()
      .map((entry) => `${entry.message}\n${entry.detail ?? ''}`)
      .join('\n')
    expect(output).toContain('leaf diagnostic')
    expect(output).toContain('sibling diagnostic')
  })

  it('exposes bounded diagnostics for cycles, wide aggregates, and primitive causes', () => {
    const cycle = new Error('cycle root')
    ;(cycle as Error & { cause?: unknown }).cause = cycle
    const wide = new AggregateError(
      Array.from({ length: 30 }, (_, index) => new Error(`child ${index}`)),
      'wide',
    )
    const primitive = new Error('primitive cause', { cause: 'network unavailable' })
    let deep = new Error('deep leaf')
    for (let index = 0; index < 12; index++) deep = new Error(`level ${index}`, { cause: deep })

    const cyclicText = formatAppLogDiagnostic(cycle)
    const wideText = formatAppLogDiagnostic(wide)
    const deepText = formatAppLogDiagnostic(deep)
    const primitiveText = formatAppLogDiagnostic(primitive)

    expect(cyclicText).toContain('[cycle]')
    expect(wideText).toContain('[error diagnostics truncated]')
    expect(wideText.length).toBeLessThanOrEqual(8000)
    expect(deepText).toContain('[error diagnostics truncated]')
    expect(primitiveText).toContain('network unavailable')
  })

  it('scrubs nested messages, codes, and stacks before storing a bounded diagnostic', () => {
    const nearLimit = formatAppLogDiagnostic(
      `${'x'.repeat(7985)} PASSWORD=${'edgeSecret'.repeat(4)}`,
    )
    expect(nearLimit).toContain('PASSWORD=***')
    expect(nearLimit).not.toContain('edgeSecret')
    expect(nearLimit.length).toBeLessThanOrEqual(8000)

    const cause = new Error('PASSWORD=messageSecret') as Error & { code?: string }
    cause.code = 'API_KEY=codeSecret'
    cause.stack = `${cause.stack}\nPASSWORD=stackSecret`
    const outer = new Error('outer', { cause })
    const target = fakeConsole()
    const log = createAppLog()
    captureConsole(log, target)

    target.error(outer)
    target.error(`${'x'.repeat(7985)} PASSWORD=${'edgeSecret'.repeat(4)}`)

    const output = log
      .entries()
      .map((entry) => `${entry.message}\n${entry.detail ?? ''}`)
      .join('\n')
    expect(output).toContain('PASSWORD=***')
    expect(output).not.toContain('edgeSecret')
    expect(output).toContain('API_KEY=***')
    expect(output).not.toContain('messageSecret')
    expect(output).not.toContain('codeSecret')
    expect(output).not.toContain('stackSecret')
    expect(
      log.entries().every((entry) => `${entry.message}\n${entry.detail ?? ''}`.length <= 8000),
    ).toBe(true)
  })

  it('does not log what the log itself prints while writing', () => {
    const target = fakeConsole()
    // A push that prints, as a failing send would: one line, not a loop.
    const log = createAppLog({ onEntry: () => target.warn('push failed') })
    captureConsole(log, target)
    target.info('hello')
    expect(log.entries().map((e) => e.message)).toEqual(['hello'])
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTurnSignals, submits } from '../main/host/pty-signals'

afterEach(() => {
  vi.useRealTimers()
})

function rig(idleMs = 100) {
  vi.useFakeTimers()
  const edges: string[] = []
  const signals = createTurnSignals({
    idleMs,
    onBegin: () => edges.push('begin'),
    onEnd: () => edges.push('end'),
  })
  return { signals, edges }
}

describe('turn signals', () => {
  it('recognizes Enter outside bracketed paste', () => {
    expect(submits('\r')).toBe(true)
    expect(submits('\x1b[200~line\rwrapped\x1b[201~')).toBe(false)
  })

  it('ends an inferred turn after quiet output', () => {
    const { signals, edges } = rig()
    signals.input('\r')
    expect(edges).toEqual(['begin'])
    vi.advanceTimersByTime(100)
    expect(edges).toEqual(['begin', 'end'])
  })

  it('keeps native status authoritative until an explicit resting status', () => {
    const { signals, edges } = rig()
    signals.status('working')
    vi.advanceTimersByTime(500)
    signals.output('final prose and \\x07')
    signals.input('\r')
    signals.end()
    expect(edges).toEqual(['begin'])
    signals.status('blocked')
    signals.input('\r')
    signals.status('working')
    signals.status('idle')
    expect(edges).toEqual(['begin', 'end'])
  })
})

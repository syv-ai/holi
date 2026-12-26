import { expect, it } from 'vitest'
import { readLastTurn } from '../main/last-turn'

it('names each file sync brought to the run, with the latest time it came', async () => {
  const first = { base: 'a', end: 'b', at: '2026-01-01T10:00:00Z' }
  const second = { base: 'c', end: 'd', at: '2026-01-01T10:05:00Z' }
  const files: Record<string, string[]> = {
    'a..b': ['once.md', 'twice.md'],
    'c..d': ['twice.md'],
    'x..y': ['other-run.md'],
  }
  const turns = [
    { at: '2026-01-01T10:09:00Z', sessionId: 'other', incoming: { ...first, base: 'x', end: 'y' } },
    { at: '2026-01-01T10:08:00Z', sessionId: 'job' },
    { at: '2026-01-01T10:06:00Z', sessionId: 'job', incoming: second },
    { at: '2026-01-01T10:04:00Z', sessionId: 'job', incoming: first },
  ]
  const call = async (name: string, params: unknown): Promise<unknown> => {
    if (name === 'agent.turns') return turns
    const { base, end } = params as { base: string; end: string }
    return files[`${base}..${end}`]!.map((path) => ({ path }))
  }
  expect(await readLastTurn(call, 'job')).toEqual({
    at: Date.parse(turns[1]!.at),
    brought: new Map([
      ['once.md', Date.parse(first.at)],
      ['twice.md', Date.parse(second.at)],
    ]),
  })
  expect(await readLastTurn(call, 'absent')).toBeNull()
})

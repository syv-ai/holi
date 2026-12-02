/**
 * A Dash task Radar starts for an item stays the item's: Radar remembers it,
 * and one click on the item afterwards opens that task rather than making
 * another, while a project or words of the person's own start a new one.
 */
import { describe, expect, it } from 'vitest'
import { radarCapabilities, type RadarCapabilityDeps } from '../main/capabilities'
import type { RadarPayload } from '../main/radar'
import type { Item } from '../shared/rank'

const item = (over: Partial<Item> = {}): Item => ({
  id: 'mail:t1',
  signalId: 'mail:t1',
  source: 'mail',
  kind: 'message',
  title: 'Answer Adam',
  reason: 'r',
  tier: 2,
  pinned: false,
  version: 'v1',
  at: '2026-12-01T08:00:00Z',
  ...over,
})

function setup(it: Item) {
  const calls: unknown[][] = []
  const payload = { view: { now: [it], next: [], waiting: [], followUps: [], later: [] } }
  const caps = radarCapabilities({
    radar: {
      payload: async () => payload as unknown as RadarPayload,
      linkDash: async (...args: unknown[]) => {
        calls.push(['link', ...args])
        return payload as unknown as RadarPayload
      },
    },
    dash: {
      start: async (...args: unknown[]) => {
        calls.push(['start', ...args.slice(1)])
        return { taskId: 'd9', created: true }
      },
      open: async (task: string) => void calls.push(['open', task]),
    },
  } as unknown as RadarCapabilityDeps)
  const dash = (raw: unknown) =>
    caps['radar.dash'].run({} as never, caps['radar.dash'].params(raw) as never)
  return { dash, calls }
}

describe('Dash on an item', () => {
  it('remembers the task it made, told the words the person wrote', async () => {
    const { dash, calls } = setup(item())
    await dash({ id: 'mail:t1', project: 'p2', prompt: ' Only the PDF. ' })
    expect(calls).toEqual([
      ['start', 'p2', 'Only the PDF.'],
      ['link', 'mail:t1', 'd9'],
    ])
  })

  it('opens the task already going, and starts another when asked to', async () => {
    const { dash, calls } = setup(item({ dash: { task: 'd1', state: 'working' } }))
    expect(await dash({ id: 'mail:t1' })).toEqual({ taskId: 'd1', created: false })
    await dash({ id: 'mail:t1', project: 'p2' })
    expect(calls).toEqual([
      ['open', 'd1'],
      ['start', 'p2', undefined],
      ['link', 'mail:t1', 'd9'],
    ])
  })

  it('starts a new one when the last is done in Dash', async () => {
    const { dash, calls } = setup(item({ dash: { task: 'd1', state: 'finished' } }))
    await dash({ id: 'mail:t1' })
    expect(calls[0]).toEqual(['start', undefined, undefined])
  })
})

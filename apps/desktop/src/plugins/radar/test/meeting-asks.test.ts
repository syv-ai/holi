/**
 * A meeting's asks (docs/features/radar.md, Triage): each change it asked
 * of my work is an item, and one not placed yet goes to the project its
 * siblings from the same meeting were placed in.
 */
import { describe, expect, it } from 'vitest'
import { rank, viewItems } from '../shared/rank'
import { EMPTY_STATE, type RadarState, type Signal } from '../shared/signal'

const NOW = Date.parse('2026-12-07T13:00:00Z')

const meeting: Signal = {
  id: 'meetings:M/Sync.meeting',
  source: 'meetings',
  kind: 'message',
  title: 'Sync',
  path: 'M/Sync.meeting',
  at: '2026-12-07T11:00:00Z',
  version: 'v2',
}

const state = (over: Partial<RadarState> = {}): RadarState => ({
  ...EMPTY_STATE,
  signals: { meetings: [meeting] },
  verdicts: {
    [meeting.id]: {
      version: 'v2',
      asks: [{ title: 'Send the contract' }, { title: 'Show the text line by line' }],
      at: '2026-12-07T12:00:00Z',
    },
  },
  ...over,
})

const projects = (s: RadarState) =>
  Object.fromEntries(viewItems(rank(s, NOW)).map((i) => [i.title, i.project]))

describe('a meeting’s asks', () => {
  it('go where their siblings were placed until placed themselves', () => {
    const curated = state({
      curation: { ...EMPTY_STATE.curation, assign: { [`${meeting.id}#0`]: 'Museum' } },
    })
    expect(projects(curated)).toEqual({
      'Send the contract': 'Museum',
      'Show the text line by line': 'Museum',
    })
  })

  it('take the person’s placement of a sibling over the curator’s', () => {
    const s = state({
      placed: { [`${meeting.id}#0`]: 'Game' },
      curation: {
        ...EMPTY_STATE.curation,
        assign: { [`${meeting.id}#0`]: 'Museum', [`${meeting.id}#1`]: 'Museum' },
      },
    })
    expect(projects(s)).toEqual({
      'Send the contract': 'Game',
      'Show the text line by line': 'Museum',
    })
  })
})

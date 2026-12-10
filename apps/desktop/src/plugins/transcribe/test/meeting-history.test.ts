import { describe, expect, it } from 'vitest'
import { groupMeetings } from '../shared/meeting-history'
import type { MeetingSummary } from '../shared/meeting'

const now = new Date(2026, 11, 9, 15, 0).getTime() // a Wednesday
const at = (day: number, hour = 10) => new Date(2026, 11, day, hour).getTime()
const meeting = (id: string, startedAt: number, phase: MeetingSummary['phase'] = 'done') => ({
  id,
  title: id,
  startedAt,
  phase,
  cards: 0,
  folder: `meetings/${id}`,
})

describe('groupMeetings', () => {
  it('puts what is still under way first, then the history by when it was', () => {
    const groups = groupMeetings(
      [
        meeting('live', at(9, 14), 'recording'),
        meeting('today', at(9, 9)),
        meeting('monday', at(7)),
        meeting('last-week', at(2)),
        meeting('broken', at(1), 'failed'),
      ],
      now,
    )
    expect(groups.map((g) => [g.label, g.meetings.map((m) => m.id)])).toEqual([
      ['In progress', ['live', 'broken']],
      ['Today', ['today']],
      ['This week', ['monday']],
      ['Earlier', ['last-week']],
    ])
  })

  it('leaves out a group with nothing in it', () => {
    expect(groupMeetings([meeting('today', at(9, 9))], now).map((g) => g.label)).toEqual(['Today'])
  })
})

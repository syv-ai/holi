import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { nextCronTime, parseCron } from '../src/cron'
import { dueRun, latestDueRun, type ScheduleWhen } from '../src/schedule'

const ZONE = 'Europe/Copenhagen'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const FALL_BACK = Date.UTC(2026, 9, 25, 1, 0)
const SPRING_FORWARD = Date.UTC(2026, 2, 29, 1, 0)

const whenOf = (...lines: string[]): ScheduleWhen => ({
  kind: 'cron',
  crons: lines.map(parseCron),
})

const walked = (when: ScheduleWhen, since: Date, now: Date): Date | null => {
  let last: Date | null = null
  let from = since
  for (;;) {
    const due = dueRun(when, from, now)
    if (due === null) return last
    last = due
    from = due
  }
}

const SCHEDULES = [
  ['*/5 * * * *'],
  ['*/15 * * * *'],
  ['*/30 * * * *'],
  ['30 * * * *'],
  ['0 * * * *'],
  ['30 2 * * *'],
  ['59 2 * * 0'],
  ['15,45 1-3 * * *'],
  ['0 9 * * *', '30 2 * * *', '*/20 * * * 0'],
  ['10 2 * * *', '50 2 * * *'],
]
const SINCE_BEFORE = [
  -13 * HOUR,
  -2 * HOUR - 7 * MINUTE,
  -1 * HOUR,
  -35 * MINUTE,
  -5 * MINUTE,
  0,
  5 * MINUTE,
  34 * MINUTE,
  59 * MINUTE,
  HOUR + 5 * MINUTE,
  -9 * DAY,
]
const NOW_AFTER = [
  -30 * MINUTE,
  6 * MINUTE,
  10 * MINUTE,
  59 * MINUTE,
  HOUR,
  HOUR + 14 * MINUTE,
  2 * HOUR + 5 * MINUTE,
  3 * HOUR + 40 * MINUTE,
  6 * HOUR + 30 * MINUTE + 20_000,
  17 * HOUR + 41 * MINUTE,
  35 * HOUR,
  12 * DAY + 3 * MINUTE,
]

describe('latestDueRun on the nights the clock changes', () => {
  const zoneBefore = process.env['TZ']

  beforeAll(() => {
    process.env['TZ'] = ZONE
  })

  afterAll(() => {
    if (zoneBefore === undefined) delete process.env['TZ']
    else process.env['TZ'] = zoneBefore
  })

  it('runs in a zone whose clock changes on those nights', () => {
    expect(new Date(FALL_BACK).getHours()).toBe(new Date(FALL_BACK - HOUR).getHours())
    expect(new Date(SPRING_FORWARD).getHours()).toBe(new Date(SPRING_FORWARD - HOUR).getHours() + 2)
  })

  const NIGHTS: [string, number][] = [
    ['back', FALL_BACK],
    ['forward', SPRING_FORWARD],
  ]

  it.each(
    NIGHTS.flatMap(([night, change]) => SCHEDULES.map((lines) => [lines, night, change] as const)),
  )('finds what a walk from the last check finds: %j, clock going %s', (lines, _, change) => {
    const when = whenOf(...lines)
    const differing: string[] = []
    for (const before of SINCE_BEFORE) {
      for (const after of NOW_AFTER) {
        const since = new Date(change + before)
        const now = new Date(change + after)
        if (now.getTime() <= since.getTime()) continue
        const found = latestDueRun(when, since, now)
        const expected = walked(when, since, now)
        if (found?.getTime() !== expected?.getTime())
          differing.push(
            `${since.toISOString()} to ${now.toISOString()}: ${found?.toISOString()} for ${expected?.toISOString()}`,
          )
      }
    }
    expect(differing).toEqual([])
  })

  it('stays within a few questions per halving across a year of clock changes', () => {
    const lines = ['*/5 * * * *', '30 2 * * *', '15,45 1-3 * * *']
    const when = whenOf(...lines)
    const CHANGES_IN_A_YEAR = 2
    const QUESTIONS_PER_CHANGE = 14
    let most = 0
    for (const after of NOW_AFTER) {
      const since = new Date(FALL_BACK - 300 * DAY)
      const now = new Date(FALL_BACK + after)
      let asked = 0
      latestDueRun(when, since, now, (cron, from) => {
        asked++
        return nextCronTime(cron, from)
      })
      most = Math.max(most, asked)
    }
    const halvings = Math.ceil(Math.log2((300 * DAY + 12 * DAY) / MINUTE))
    expect(most).toBeLessThanOrEqual(
      lines.length * (halvings + 2 + CHANGES_IN_A_YEAR * QUESTIONS_PER_CHANGE),
    )
  })
})

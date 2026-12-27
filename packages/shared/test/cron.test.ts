import { describe, expect, it } from 'vitest'
import {
  CronError,
  describeCron,
  neverComes,
  nextCronTime,
  parseCron,
  shortestGapMinutes,
} from '../src/cron'

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)

describe('parseCron', () => {
  it('reads steps, ranges, lists and names', () => {
    const c = parseCron('*/15 9-17 * jan,mar mon-fri')
    expect([...c.minutes]).toEqual([0, 15, 30, 45])
    expect([...c.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect([...c.months]).toEqual([1, 3])
    expect([...c.weekdays]).toEqual([1, 2, 3, 4, 5])
    expect(c.anyDay).toBe(true)
    expect(c.anyWeekday).toBe(false)
  })

  it('folds a 7 into Sunday, and expands the macros', () => {
    expect([...parseCron('0 0 * * 7').weekdays]).toEqual([0])
    expect([...parseCron('@daily').hours]).toEqual([0])
  })

  it('says which field is wrong', () => {
    expect(() => parseCron('* * *')).toThrow(/five fields/)
    expect(() => parseCron('60 * * * *')).toThrow(CronError)
    expect(() => parseCron('0 25 * * *')).toThrow(/hour/)
    expect(() => parseCron('*/0 * * * *')).toThrow(/step/)
    expect(() => parseCron('0 9-5 * * *')).toThrow(/backwards/)
  })
})

describe('nextCronTime', () => {
  it('finds the next half hour', () => {
    expect(nextCronTime(parseCron('*/30 * * * *'), at(2026, 10, 8, 10, 7))).toEqual(
      at(2026, 10, 8, 10, 30),
    )
  })

  it('is strictly after, so a run at the moment itself looks ahead', () => {
    expect(nextCronTime(parseCron('*/30 * * * *'), at(2026, 10, 8, 10, 30))).toEqual(
      at(2026, 10, 8, 11, 0),
    )
  })

  it('skips the weekend for a weekday schedule', () => {
    expect(nextCronTime(parseCron('0 9 * * 1-5'), at(2026, 10, 9, 10))).toEqual(at(2026, 10, 12, 9))
  })

  it('matches either day field when both are restricted', () => {
    expect(nextCronTime(parseCron('0 8 15 * 1'), at(2026, 10, 9))).toEqual(at(2026, 10, 12, 8))
  })

  it('crosses into the next year', () => {
    expect(nextCronTime(parseCron('0 0 1 1 *'), at(2026, 10, 8))).toEqual(at(2027, 1, 1))
  })

  it('answers null for a date that never comes', () => {
    expect(nextCronTime(parseCron('0 0 30 2 *'), at(2026, 1, 1))).toBeNull()
  })

  it('finds a leap day, across a century without one', () => {
    const leapDay = parseCron('0 0 29 2 *')
    expect(nextCronTime(leapDay, at(2026, 3, 1))).toEqual(at(2028, 2, 29))
    expect(nextCronTime(leapDay, at(2096, 2, 29))).toEqual(at(2104, 2, 29))
  })

  it('looks at months, not minutes, for a date that is rare or never comes', () => {
    for (const line of ['0 0 31 2 *', '0 0 29 2 *', '*/5 * 30 2 *']) {
      let asked = 0
      class CountedMonths extends Set<number> {
        override has(month: number): boolean {
          asked++
          return super.has(month)
        }
      }
      const cron = parseCron(line)
      nextCronTime({ ...cron, months: new CountedMonths(cron.months) }, at(2096, 2, 29))
      const monthsBetweenLeapDays = 8 * 12
      expect(asked).toBeLessThanOrEqual(2 * (monthsBetweenLeapDays + 1))
    }
  })
})

describe('neverComes', () => {
  it('is true only of a day no named month has', () => {
    const never = ['0 0 31 2 *', '0 0 30,31 2 *', '0 9 31 2,4,6,9,11 *']
    const rare = ['0 0 29 2 *', '0 0 29 2 1', '0 0 31 2 1', '0 0 31 2,3 *', '0 9 * * *']
    expect(never.filter((line) => !neverComes(parseCron(line)))).toEqual([])
    expect(rare.filter((line) => neverComes(parseCron(line)))).toEqual([])
  })
})

describe('shortestGapMinutes', () => {
  it('only counts a midnight gap when the schedule can run on consecutive days', () => {
    expect(shortestGapMinutes(parseCron('0,59 0,23 * * 1'))).toBe(59)
    expect(shortestGapMinutes(parseCron('0,59 0,23 * * 0,1'))).toBe(1)
    expect(shortestGapMinutes(parseCron('0,59 0,23 1,31 1 *'))).toBe(59)
  })
  it('reads the densest stretch of a day', () => {
    expect(shortestGapMinutes(parseCron('*/30 * * * *'))).toBe(30)
    expect(shortestGapMinutes(parseCron('* * * * *'))).toBe(1)
    expect(shortestGapMinutes(parseCron('0 9 * * *'))).toBe(24 * 60)
    expect(shortestGapMinutes(parseCron('1,58 0,23 * * *'))).toBe(3)
  })
})

describe('describeCron', () => {
  it('says the common shapes in words', () => {
    expect(describeCron(parseCron('*/30 * * * *'))).toMatch(/30.*min/i)
    expect(describeCron(parseCron('5 * * * *'))).toMatch(/hour.*:05/i)
    expect(describeCron(parseCron('0 9 * * *'))).toMatch(/day.*09:00/i)
    expect(describeCron(parseCron('30 8 * * 1-5'))).toMatch(/weekday.*08:30/i)
    expect(describeCron(parseCron('0 */2 * * *'))).toMatch(/2.*hour.*:00/i)
    expect(describeCron(parseCron('*/30 7-18 * * 1-5'))).toMatch(/30.*min.*07:00.*18:59.*weekday/i)
  })

  it('reads anything else as itself', () => {
    expect(describeCron(parseCron('0 8 1 * *'))).toBe('0 8 1 * *')
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import { nextCronTime, parseCron } from '../src/cron'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const COPENHAGEN = 'Europe/Copenhagen'
const LORD_HOWE = 'Australia/Lord_Howe'
const SANTIAGO = 'America/Santiago'

const zoneBefore = process.env['TZ']

afterEach(() => {
  if (zoneBefore === undefined) delete process.env['TZ']
  else process.env['TZ'] = zoneBefore
})

function moments(zone: string, line: string, from: string, to: string): string[] {
  process.env['TZ'] = zone
  const cron = parseCron(line)
  const out: string[] = []
  let next = nextCronTime(cron, new Date(`${from}Z`))
  while (next !== null && next.getTime() <= Date.parse(`${to}Z`)) {
    out.push(next.toISOString().slice(0, 16))
    const later = nextCronTime(cron, next)
    if (later !== null && later.getTime() <= next.getTime()) throw new Error(`stuck at ${out}`)
    next = later
  }
  return out
}

describe('nextCronTime when the clock goes back', () => {
  it('keeps an interval going through the repeated hour', () => {
    for (const line of ['*/30 * * * *', '*/30 1-3 * * *'])
      expect(moments(COPENHAGEN, line, '2026-10-25T00:00', '2026-10-25T02:00')).toEqual([
        '2026-10-25T00:30',
        '2026-10-25T01:00',
        '2026-10-25T01:30',
        '2026-10-25T02:00',
      ])
    expect(moments(COPENHAGEN, '0 * * * *', '2026-10-24T23:00', '2026-10-25T02:00')).toEqual([
      '2026-10-25T00:00',
      '2026-10-25T01:00',
      '2026-10-25T02:00',
    ])
  })

  it('takes an even step for an interval whatever its first minute, and uneven minutes not', () => {
    const night = (line: string) =>
      moments(COPENHAGEN, line, '2026-10-25T00:00', '2026-10-25T02:00').map((m) => m.slice(11))
    expect(night('5/15 1-3 * * *')).toEqual([
      '00:05',
      '00:20',
      '00:35',
      '00:50',
      '01:05',
      '01:20',
      '01:35',
      '01:50',
    ])
    expect(night('15,45 1-3 * * *')).toEqual(['00:15', '00:45', '01:15', '01:45'])
    expect(night('*/25 1-3 * * *')).toEqual(['00:25', '00:50', '01:00', '01:25', '01:50', '02:00'])
    expect(night('10,50 1-3 * * *')).toEqual(['00:10', '00:50'])
  })

  it('runs a fixed time once, the first time the clock shows it', () => {
    expect(moments(COPENHAGEN, '30 2 * * *', '2026-10-24T12:00', '2026-10-26T12:00')).toEqual([
      '2026-10-25T00:30',
      '2026-10-26T01:30',
    ])
    expect(moments(COPENHAGEN, '30 2 * * *', '2026-10-25T01:10', '2026-10-26T12:00')).toEqual([
      '2026-10-26T01:30',
    ])
  })

  it('holds for a half-hour change', () => {
    expect(moments(LORD_HOWE, '45 1 * * *', '2026-04-04T00:00', '2026-04-05T16:00')).toEqual([
      '2026-04-04T14:45',
      '2026-04-05T15:15',
    ])
    expect(moments(LORD_HOWE, '*/30 * * * *', '2026-04-04T14:00', '2026-04-04T15:30')).toEqual([
      '2026-04-04T14:30',
      '2026-04-04T15:00',
      '2026-04-04T15:30',
    ])
  })

  it('holds for a change at midnight, which repeats the last hour of the day before', () => {
    expect(moments(SANTIAGO, '30 23 * * *', '2026-04-04T12:00', '2026-04-06T12:00')).toEqual([
      '2026-04-05T02:30',
      '2026-04-06T03:30',
    ])
    expect(moments(SANTIAGO, '0 0 * * *', '2026-04-04T12:00', '2026-04-05T12:00')).toEqual([
      '2026-04-05T04:00',
    ])
  })
})

describe('nextCronTime when the clock goes forward', () => {
  it('runs the fixed times in the skipped hour once, when the clock jumps', () => {
    expect(moments(COPENHAGEN, '30 2 * * *', '2026-03-28T00:00', '2026-03-30T12:00')).toEqual([
      '2026-03-28T01:30',
      '2026-03-29T01:00',
      '2026-03-30T00:30',
    ])
    for (const line of ['10,50 2 * * *', '*/30 2 * * *'])
      expect(moments(COPENHAGEN, line, '2026-03-28T12:00', '2026-03-29T12:00')).toEqual([
        '2026-03-29T01:00',
      ])
  })

  it('adds no run to an interval that goes on after the jump, whatever its first minute', () => {
    const morning = (line: string) =>
      moments(COPENHAGEN, line, '2026-03-29T00:30', '2026-03-29T12:00').map((m) => m.slice(11))
    expect(morning('5/15 1-3 * * *')).toEqual([
      '00:35',
      '00:50',
      '01:05',
      '01:20',
      '01:35',
      '01:50',
    ])
    expect(morning('5-59/10 1-3 * * *').slice(0, 4)).toEqual(['00:35', '00:45', '00:55', '01:05'])
    expect(morning('5/15 1-2 * * *')).toEqual(['00:35', '00:50', '01:00'])
    expect(morning('10,50 1-3 * * *')).toEqual(['00:50', '01:00', '01:10', '01:50'])
  })

  it('adds no run to a line that takes every hour', () => {
    expect(moments(COPENHAGEN, '30 * * * *', '2026-03-29T00:00', '2026-03-29T02:00')).toEqual([
      '2026-03-29T00:30',
      '2026-03-29T01:30',
    ])
  })

  it('holds for a half-hour change', () => {
    expect(moments(LORD_HOWE, '15 2 * * *', '2026-10-03T00:00', '2026-10-04T16:00')).toEqual([
      '2026-10-03T15:30',
      '2026-10-04T15:15',
    ])
  })

  it('holds for a day that has no midnight', () => {
    for (const line of ['0 0 * * *', '0 0 6 9 *', '0 0 * * 0'])
      expect(moments(SANTIAGO, line, '2026-09-05T12:00', '2026-09-06T12:00')).toEqual([
        '2026-09-06T04:00',
      ])
  })
})

describe('nextCronTime near a clock change', () => {
  it.each([COPENHAGEN, LORD_HOWE, SANTIAGO, 'America/New_York'])(
    'is always later than what it was asked from: %s',
    (zone) => {
      process.env['TZ'] = zone
      const crons = ['*/5 * * * *', '30 2 * * *', '*/20 0-3 * * *', '15,45 23 * * *'].map(parseCron)
      const changes: number[] = []
      for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += DAY)
        if (new Date(t).getTimezoneOffset() !== new Date(t + DAY).getTimezoneOffset())
          changes.push(t)
      expect(changes).toHaveLength(2)
      const stuck: string[] = []
      for (const change of changes)
        for (let from = change - 3 * HOUR; from < change + DAY + 3 * HOUR; from += 7 * MINUTE)
          for (const cron of crons)
            if (!(nextCronTime(cron, new Date(from))!.getTime() > from))
              stuck.push(`${cron.source} from ${new Date(from).toISOString()}`)
      expect(stuck).toEqual([])
    },
  )
})

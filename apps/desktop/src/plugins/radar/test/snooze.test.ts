import { describe, expect, it } from 'vitest'
import { snoozeUntil } from '../shared/snooze'

// A Tuesday, 10:00 local.
const NOW = new Date(2026, 11, 1, 10, 0).getTime()
const local = (iso: string | null) => (iso === null ? null : new Date(iso))

describe('snoozeUntil', () => {
  it('reads spans', () => {
    expect(snoozeUntil('3h', NOW)).toBe(new Date(NOW + 3 * 3_600_000).toISOString())
    expect(snoozeUntil('2d', NOW)).toBe(new Date(NOW + 2 * 86_400_000).toISOString())
  })

  it('wakes a named day at eight', () => {
    const t = local(snoozeUntil('tomorrow', NOW))!
    expect([t.getDate(), t.getHours()]).toEqual([2, 8])
    const mon = local(snoozeUntil('monday', NOW))!
    expect([mon.getDay(), mon.getDate()]).toEqual([1, 7])
    // Today's own weekday is next week's.
    expect(local(snoozeUntil('tue', NOW))!.getDate()).toBe(8)
    expect(local(snoozeUntil('next-week', NOW))!.getDate()).toBe(7)
    expect(local(snoozeUntil('2026-12-24', NOW))!.getHours()).toBe(8)
  })

  it('refuses what is not later', () => {
    expect(snoozeUntil('2026-11-01', NOW)).toBeNull()
    expect(snoozeUntil('soon', NOW)).toBeNull()
    expect(snoozeUntil('0h', NOW)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { gridFocusMove, isoWeek, monthGrid } from '../src/calendar'

const flat = (year: number, month: number) => monthGrid(year, month).flat()

describe('monthGrid', () => {
  it('is always six rows of seven, whatever the month needs', () => {
    for (const [year, month] of [
      [2027, 2],
      [2026, 6],
      [2026, 8],
      [2028, 2],
    ] as const) {
      const grid = monthGrid(year, month)
      expect(grid, `${year}-${month}`).toHaveLength(6)
      for (const week of grid) expect(week).toHaveLength(7)
    }
  })

  it('borrows no leading days when the month starts on a Monday', () => {
    const grid = monthGrid(2026, 6)
    expect(grid[0]![0]).toEqual({ date: '2026-06-01', inMonth: true })
  })

  it('borrows six leading days when the month starts on a Sunday, being Monday-first', () => {
    const grid = monthGrid(2026, 2)
    expect(grid[0]![0]).toEqual({ date: '2026-01-26', inMonth: false })
    expect(grid[0]![6]).toEqual({ date: '2026-02-01', inMonth: true })
  })

  it('contains the leap day, in the month', () => {
    expect(flat(2028, 2)).toContainEqual({ date: '2028-02-29', inMonth: true })
    expect(flat(2026, 2).map((d) => d.date)).not.toContain('2026-02-29')
  })

  it('runs one day at a time across both month boundaries', () => {
    const days = flat(2026, 8).map((d) => d.date)
    expect(days).toHaveLength(42)
    for (let i = 1; i < days.length; i++) {
      const prev = Date.parse(`${days[i - 1]}T00:00:00Z`)
      expect(Date.parse(`${days[i]}T00:00:00Z`) - prev, `${days[i - 1]} → ${days[i]}`).toBe(
        86_400_000,
      )
    }
  })

  it('marks exactly the month s own days as inMonth', () => {
    const inMonth = flat(2026, 8).filter((d) => d.inMonth)
    expect(inMonth).toHaveLength(31)
    expect(inMonth[0]!.date).toBe('2026-08-01')
    expect(inMonth.at(-1)!.date).toBe('2026-08-31')
  })

  it('normalises a month outside 1-12 into the neighbouring year', () => {
    expect(monthGrid(2026, 13)).toEqual(monthGrid(2027, 1))
    expect(monthGrid(2026, 0)).toEqual(monthGrid(2025, 12))
  })
})

describe('gridFocusMove', () => {
  it('walks a week down, out of the month it started in', () => {
    expect(gridFocusMove('2026-08-27', 'ArrowDown')).toBe('2026-09-03')
  })

  it('pages a month at a time, clamping to a day that month has', () => {
    expect(gridFocusMove('2026-03-31', 'PageUp')).toBe('2026-02-28')
    expect(gridFocusMove('2026-01-31', 'PageDown')).toBe('2026-02-28')
  })

  it('claims nothing else', () => {
    for (const key of ['Tab', 'Escape', 'Enter', ' ', 'a']) {
      expect(gridFocusMove('2026-08-27', key)).toBeNull()
    }
  })
})

describe('isoWeek', () => {
  it('numbers a week by its Thursday, as ISO does', () => {
    expect(isoWeek('2026-09-28')).toBe(40)
    expect(isoWeek('2026-01-01')).toBe(1)
    expect(isoWeek('2026-12-31')).toBe(53)
    expect(isoWeek('2027-01-01')).toBe(53)
  })
})

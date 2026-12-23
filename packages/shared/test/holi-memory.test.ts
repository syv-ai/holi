import { describe, expect, it } from 'vitest'
import {
  addMemoryEntry,
  archiveMemoryEntries,
  fitMemoryBudget,
  loadedMemory,
  MEMORY_MAX_BYTES,
  MEMORY_MAX_LINES,
  memoryEntry,
  memoryLines,
  removeMemoryEntry,
  searchMemory,
  sinceDate,
  supersedeMemoryEntry,
  topicName,
  withLineEdited,
} from '../src/holi-memory'

describe('a Holi memory entry', () => {
  it('is one dated bullet, secrets redacted', () => {
    expect(memoryEntry('Likes  short\nreplies', '2026-10-04', '2026-11-01')).toBe(
      '- 2026-10-04 · Likes short replies · until 2026-11-01',
    )
    expect(memoryEntry('token: ghp_abcdefghijklmnopqrstuvwx', '2026-10-04')).toContain('«redacted')
    expect(() => memoryEntry('  ', '2026-10-04')).toThrow(/empty/)
    expect(() => memoryEntry('x', '2026-10-04', 'soon')).toThrow(/until/)
  })

  it('is added once, superseded in place and removed only when one line matches', () => {
    const one = memoryEntry('Customer is Nordlys', '2026-10-01')
    let text = addMemoryEntry('', one).text
    expect(addMemoryEntry(text, memoryEntry('Customer is Nordlys', '2026-10-02')).added).toBe(false)
    text = supersedeMemoryEntry(
      text,
      'Nordlys',
      memoryEntry('Customer is Nordlys A/S', '2026-10-04'),
      '2026-10-04',
    )
    expect(text).toBe(
      '- ~~2026-10-01 · Customer is Nordlys~~ · superseded 2026-10-04\n- 2026-10-04 · Customer is Nordlys A/S\n',
    )
    expect(() => removeMemoryEntry(text, 'Elsewhere')).toThrow(/no memory entry/)
    expect(removeMemoryEntry(text, 'A/S').text).not.toContain('A/S')
  })

  it('lists, edits and keeps a person’s own undated lines undated', () => {
    const text = '# Memory\n\n- 2026-10-01 · Dated · until 2026-12-01\n- My own note\n'
    const lines = memoryLines(text)
    expect(lines.map((l) => l.text)).toEqual(['Dated', 'My own note'])
    expect(lines[0]).toMatchObject({ date: '2026-10-01', until: '2026-12-01', struck: false })
    expect(withLineEdited(text, 3, 'Mine, reworded', '2026-10-05')).toContain('- Mine, reworded')
    expect(withLineEdited(text, 2, 'Redated', '2026-10-05')).toContain(
      '- 2026-10-05 · Redated · until 2026-12-01',
    )
  })
})

describe('a date a fact holds until', () => {
  it('is a day on the calendar, on or after the day it is remembered', () => {
    expect(() => memoryEntry('x', '2026-10-04', '2026-13-45')).toThrow()
    expect(() => memoryEntry('x', '2026-10-04', '2026-02-30')).toThrow()
    expect(() => memoryEntry('x', '2026-10-04', '2026-10-03')).toThrow()
    expect(memoryLines(memoryEntry('x', '2026-10-04', '2026-10-04'))[0]!.until).toBe('2026-10-04')
    expect(memoryLines(memoryEntry('x', '2028-02-28', '2028-02-29'))[0]!.until).toBe('2028-02-29')
  })

  it('is judged the same when the fact itself ends in one', () => {
    expect(() => memoryEntry('x · until 2026-10-03', '2026-10-04')).toThrow()
    expect(() => memoryEntry('x · until 2026-13-45', '2026-10-04')).toThrow()
  })

  it('stays on a line a person edits after it passed', () => {
    const text = '- 2026-10-01 · Frozen · until 2026-10-02\n'
    expect(memoryLines(withLineEdited(text, 0, 'Thawed', '2026-10-05'))[0]).toMatchObject({
      text: 'Thawed',
      until: '2026-10-02',
    })
  })

  it('replaces the dated line of the same fact when it differs', () => {
    const own = '- Deploys are frozen'
    const text = `${own}\n${memoryEntry('Deploys are frozen', '2026-10-01', '2026-10-10')}\n- 2026-10-02 · Other\n`
    const same = addMemoryEntry(text, memoryEntry('Deploys are frozen', '2026-10-04', '2026-10-10'))
    expect(same).toMatchObject({ added: false, replaced: false, text })
    const later = addMemoryEntry(
      text,
      memoryEntry('Deploys are frozen', '2026-10-04', '2026-11-01'),
    )
    expect(later).toMatchObject({ added: true, replaced: true })
    expect(later.text.split('\n')).toEqual([
      own,
      '- 2026-10-02 · Other',
      memoryEntry('Deploys are frozen', '2026-10-04', '2026-11-01'),
      '',
    ])
  })

  it('adds beside a person’s own line of the same fact and never replaces it', () => {
    const text = '- Deploys are frozen\n'
    const entry = memoryEntry('Deploys are frozen', '2026-10-04', '2026-11-01')
    expect(addMemoryEntry(text, memoryEntry('Deploys are frozen', '2026-10-04')).added).toBe(false)
    expect(addMemoryEntry(text, entry)).toEqual({
      text: `${text}${entry}\n`,
      added: true,
      replaced: false,
    })
  })
})

describe('the line revise and forget change', () => {
  const struck = '- ~~2026-10-01 · Prices in DKK~~ · superseded 2026-10-02'

  it('is found when its fact holds the strike marker', () => {
    const entry = memoryEntry('Write ~~old~~ for struck text', '2026-10-01')
    const text = `${struck}\n${entry}\n`
    expect(removeMemoryEntry(text, 'struck text')).toEqual({ text: `${struck}\n`, removed: entry })
    const revised = supersedeMemoryEntry(
      text,
      '~~old~~',
      memoryEntry('Use two tildes', '2026-10-04'),
      '2026-10-04',
    )
    expect(memoryLines(revised).map((line) => line.struck)).toEqual([true, true, false])
    expect(addMemoryEntry(text, entry).added).toBe(false)
    expect(memoryLines(text)[1]).toMatchObject({
      text: 'Write ~~old~~ for struck text',
      struck: false,
    })
  })

  it('is never a struck line, a heading or a person’s own line', () => {
    const text = `# Memory\n- My own note\n${struck}\n- 2026-10-03 · Prices in EUR\n`
    for (const find of ['Memory', 'My own', 'DKK']) {
      expect(() => removeMemoryEntry(text, find)).toThrow()
      expect(() =>
        supersedeMemoryEntry(text, find, memoryEntry('x', '2026-10-04'), '2026-10-04'),
      ).toThrow()
    }
    expect(removeMemoryEntry(text, 'Prices').removed).toBe('- 2026-10-03 · Prices in EUR')
  })
})

describe('the memory budget', () => {
  const many = (n: number): string =>
    Array.from({ length: n }, (_, i) => memoryEntry(`fact ${i}`, '2026-10-01')).join('\n') + '\n'

  it('moves struck, then expired, then the oldest out, never a person’s lines', () => {
    const text = `- my own line\n- ~~2026-01-01 · old~~ · superseded 2026-02-01\n${many(MEMORY_MAX_LINES)}`
    const { text: kept, moved } = fitMemoryBudget(text, undefined, '2026-10-21')
    expect(moved[0]).toContain('old')
    expect(kept).toContain('- my own line')
    expect(kept.trim().split('\n')).toHaveLength(MEMORY_MAX_LINES)
    expect(archiveMemoryEntries('', moved, '2026-10-21')).toMatch(
      /^# Archive\n\n.*moved 2026-10-21/,
    )
  })

  it('says where the line it was told to keep ended up', () => {
    const text = `- ~~2026-01-01 · old~~ · superseded 2026-02-01\n${many(MEMORY_MAX_LINES)}`
    const fitted = fitMemoryBudget(text, 5, '2026-10-21')
    expect(fitted.kept).toBe(4)
    expect(fitted.text.split('\n')[4]).toBe(text.split('\n')[5])
    const one = `${many(1)}${'- mine\n'.repeat(MEMORY_MAX_LINES)}`
    expect(fitMemoryBudget(one, 0, '2026-10-21')).toMatchObject({ moved: [], kept: 0 })
    expect(fitMemoryBudget(one, undefined, '2026-10-21').moved).toHaveLength(1)
  })

  it('loads the newest whole lines and counts the rest', () => {
    const all = many(MEMORY_MAX_LINES + 3)
      .trim()
      .split('\n')
    const { text, dropped } = loadedMemory(`${all.join('\n')}\n`, '2026-10-21')
    expect(text.trim().split('\n')).toEqual(all.slice(3))
    expect(dropped).toBe(3)
    const wide = Array.from({ length: 30 }, (_, i) => `- line ${i} ${'x'.repeat(999)}`)
    const loaded = loadedMemory(wide.join('\n'), '2026-10-21')
    expect(new TextEncoder().encode(loaded.text).length).toBeLessThanOrEqual(MEMORY_MAX_BYTES)
    expect(loaded.text.trim().split('\n')).toEqual(wide.slice(loaded.dropped))
    expect(loaded.dropped).toBeGreaterThan(0)
  })

  it('loads a fact remembered under more of a person’s lines than load', () => {
    const own = '- mine\n'.repeat(MEMORY_MAX_LINES + 50)
    const entry = memoryEntry('Prices in DKK', '2026-10-21')
    const fitted = fitMemoryBudget(
      addMemoryEntry(own, entry).text,
      MEMORY_MAX_LINES + 50,
      '2026-10-21',
    )
    expect(fitted.moved).toEqual([])
    expect(loadedMemory(fitted.text, '2026-10-21').text.trim().split('\n').at(-1)).toBe(entry)
  })

  it('loads no line past its date, and one on its last day', () => {
    const text = [
      '- 2026-10-01 · Gone · until 2026-10-20',
      '- 2026-10-01 · Last day · until 2026-10-21',
      '- 2026-10-01 · Kept',
      '',
    ].join('\n')
    expect(loadedMemory(text, '2026-10-21')).toEqual({
      text: text.split('\n').slice(1).join('\n'),
      dropped: 0,
    })
  })
})

describe('memory search and topics', () => {
  it('finds lines by words, newest first on a tie', () => {
    const hits = searchMemory(
      [
        {
          file: 'MEMORY.md',
          text: '- 2026-10-01 · Proposal template moved\n- 2026-10-03 · Proposal due Friday\n',
        },
      ],
      'proposal',
    )
    expect(hits.map((h) => h.date)).toEqual(['2026-10-03', '2026-10-01'])
    expect(sinceDate('7d', new Date(2026, 9, 21))).toBe('2026-10-14')
  })

  it('names topics safely', () => {
    expect(topicName('customers.md')).toBe('customers')
    expect(() => topicName('archive')).toThrow()
    expect(() => topicName('../x')).toThrow()
  })
})

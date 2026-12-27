import { describe, expect, it } from 'vitest'
import {
  addMemoryEntry,
  archiveMemoryEntries,
  fitMemoryBudget,
  loadedMemory,
  MEMORY_MAX_BYTES,
  MEMORY_MAX_LINES,
  memoryDayAfter,
  memoryEntry,
  memoryLines,
  removeMemoryEntry,
  redactAddedLines,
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

  it('marks indistinguishable redacted duplicates as ambiguous without changing memory', () => {
    const held = '- 2026-10-01 · password: «redacted 12 chars»\n'
    expect(
      addMemoryEntry(held, memoryEntry('password: «redacted 12 chars»', '2026-10-04')),
    ).toEqual({
      text: held,
      outcome: 'ambiguous',
      until: undefined,
    })
  })

  it('is added once, superseded in place and removed only when one line matches', () => {
    const one = memoryEntry('Customer is Nordlys', '2026-10-01')
    let text = addMemoryEntry('', one).text
    expect(addMemoryEntry(text, memoryEntry('Customer is Nordlys', '2026-10-02')).outcome).toBe(
      'held',
    )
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
    expect(withLineEdited('- My own note · until 2026-10-02\n', 0, 'Thawed', '2026-10-05')).toBe(
      '- Thawed · until 2026-10-02\n',
    )
  })

  it('gives an example in its refusal that it takes', () => {
    for (const date of ['2026-10-04', '2026-12-31', '2028-02-28']) {
      let said = ''
      try {
        memoryEntry('x', date, 'soon')
      } catch (err) {
        said = (err as Error).message
      }
      const example = /\d{4}-\d{2}-\d{2}/.exec(said)![0]
      expect(example).toBe(memoryDayAfter(date))
      expect(memoryLines(memoryEntry('x', date, example))[0]!.until).toBe(example)
    }
  })

  it('replaces every dated line of the same fact when another last day is given', () => {
    const fact = 'Deploys are frozen'
    const own = `- ${fact}`
    const struck = `- ~~2026-09-01 · ${fact}~~ · superseded 2026-09-02`
    const text = [
      own,
      struck,
      memoryEntry(fact, '2026-10-01', '2026-10-10'),
      '- 2026-10-02 · Other',
      memoryEntry(fact, '2026-10-02', '2026-10-12'),
      '',
    ].join('\n')
    expect(
      addMemoryEntry(text, memoryEntry(fact, '2026-10-04', '2026-10-10'), '2026-10-04'),
    ).toEqual({ text, outcome: 'held', until: '2026-10-10' })
    const entry = memoryEntry(fact, '2026-10-04', '2026-11-01')
    expect(addMemoryEntry(text, entry, '2026-10-04')).toEqual({
      text: [own, struck, '- 2026-10-02 · Other', entry, ''].join('\n'),
      outcome: 'replaced',
      until: '2026-11-01',
    })
  })

  it('leaves a held fact as it stands when it is given again without a last day', () => {
    const text = `${memoryEntry('Deploys are frozen', '2026-10-01', '2026-10-10')}\n`
    for (const loadedOn of ['2026-10-04', undefined]) {
      expect(
        addMemoryEntry(text, memoryEntry('Deploys are frozen', '2026-10-04'), loadedOn),
      ).toEqual({ text, outcome: 'held', until: undefined })
    }
  })

  it('writes a fact anew when the only line of it is past its last day', () => {
    const text = '- 2026-10-01 · Deploys are frozen · until 2026-10-03\n- 2026-10-02 · Other\n'
    const entry = memoryEntry('Deploys are frozen', '2026-10-04')
    expect(addMemoryEntry(text, entry, '2026-10-04')).toEqual({
      text: `- 2026-10-02 · Other\n${entry}\n`,
      outcome: 'replaced',
      until: undefined,
    })
    expect(addMemoryEntry(text, entry).outcome).toBe('held')
  })

  it('moves a held fact last, as it stands, when it is above the lines that load', () => {
    const held = '- 2026-10-01 · Deploys are frozen · until 2026-12-01'
    const own = '- mine\n'.repeat(MEMORY_MAX_LINES + 50)
    const added = addMemoryEntry(
      `${held}\n${own}`,
      memoryEntry('Deploys are frozen', '2026-10-04'),
      '2026-10-04',
    )
    expect(added).toEqual({ text: `${own}${held}\n`, outcome: 'moved', until: undefined })
    expect(loadedMemory(added.text, '2026-10-04').text.split('\n')).toContain(held)
  })

  it('adds beside a person’s own line of the same fact and never replaces it', () => {
    const text = '- Deploys are frozen\n'
    const entry = memoryEntry('Deploys are frozen', '2026-10-04', '2026-11-01')
    expect(
      addMemoryEntry(text, memoryEntry('Deploys are frozen', '2026-10-04'), '2026-10-04').outcome,
    ).toBe('held')
    expect(addMemoryEntry(text, entry, '2026-10-04')).toEqual({
      text: `${text}${entry}\n`,
      outcome: 'added',
      until: '2026-11-01',
    })
  })
})

describe('the line revise and forget change', () => {
  const struck = '- ~~2026-10-01 · Prices in DKK~~ · superseded 2026-10-02'

  it('keeps expired CRLF history out of the prompt after revision', () => {
    const text = supersedeMemoryEntry(
      '- 2026-10-01 · Temporary · until 2026-10-03  \r\nOther\r\n',
      'Temporary',
      memoryEntry('Permanent', '2026-10-04'),
      '2026-10-04',
      true,
    )
    expect(loadedMemory(text, '2026-10-04').text).toBe('- 2026-10-04 · Permanent\nOther\n')
  })

  it('keeps expiry on a superseded line and does not load it after expiry', () => {
    const old = memoryEntry('Temporary fact', '2026-10-01', '2026-10-03')
    const text = supersedeMemoryEntry(
      `${old}\n`,
      'Temporary fact',
      memoryEntry('Replacement fact', '2026-10-04'),
      '2026-10-04',
      true,
    )
    expect(memoryLines(text)[0]).toMatchObject({
      text: 'Temporary fact',
      until: '2026-10-03',
      struck: true,
    })
    expect(memoryLines(text)[1]).not.toHaveProperty('until')
    expect(loadedMemory(text, '2026-10-04').text).not.toContain('Temporary fact')
    expect(loadedMemory(text, '2026-10-04').text).toContain('Replacement fact')
  })

  it('keeps, changes, or explicitly clears an end date when revising a fact', () => {
    const old = memoryEntry('Deploys are frozen', '2026-10-01', '2026-10-10')
    const text = `${old}\n`
    expect(
      memoryLines(
        supersedeMemoryEntry(
          text,
          'Deploys',
          memoryEntry('Deploys paused', '2026-10-04'),
          '2026-10-04',
        ),
      )[1],
    ).toMatchObject({
      text: 'Deploys paused',
      until: '2026-10-10',
    })
    expect(
      memoryLines(
        supersedeMemoryEntry(
          text,
          'Deploys',
          memoryEntry('Deploys paused', '2026-10-04', '2026-11-01'),
          '2026-10-04',
        ),
      )[1]?.until,
    ).toBe('2026-11-01')
    expect(
      memoryLines(
        supersedeMemoryEntry(
          text,
          'Deploys',
          memoryEntry('Deploys paused', '2026-10-04'),
          '2026-10-04',
          true,
        ),
      )[1],
    ).not.toHaveProperty('until')
    const expired = `${memoryEntry('Old deadline', '2026-10-01', '2026-10-03')}\n`
    expect(
      memoryLines(
        supersedeMemoryEntry(
          expired,
          'Old deadline',
          memoryEntry('Updated deadline', '2026-10-04'),
          '2026-10-04',
        ),
      )[1],
    ).toMatchObject({ text: 'Updated deadline', until: '2026-10-03' })
  })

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
    expect(addMemoryEntry(text, entry, '2026-10-04').outcome).toBe('held')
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

describe('redaction across saved lines', () => {
  it('protects fragments around a marker and keeps a one-word fact', () => {
    const text = [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC «redacted 12 chars» BKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj',
      '- 2026-10-01 · Copenhagen',
      '-----END PRIVATE KEY-----',
    ].join('\n')
    const written = redactAddedLines(text, '')
    expect(written).not.toContain('MIIEvQIB')
    expect(written).not.toContain('BKcwggSj')
    expect(written).toContain('Copenhagen')
  })
  it('redacts a private key even when an existing marker lies between its delimiters', () => {
    const begin = '-----BEGIN PRIVATE KEY-----'
    const end = '-----END PRIVATE KEY-----'
    const before = `- 2026-10-01 · ${begin} first-half\n- 2026-10-02 · «redacted 12 chars»\n`
    const text = `- 2026-10-01 · ${begin} first-half\n- 2026-10-02 · «redacted 12 chars» second-half ${end}\n`
    const written = redactAddedLines(text, before)
    expect(written).not.toContain(begin)
    expect(written).not.toContain('first-half')
    expect(written).not.toContain('second-half')
    expect(written).not.toContain(end)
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
  })

  it('moves a fact only when that can bring the memory within its budget, and says when it cannot', () => {
    const own = '- mine\n'.repeat(MEMORY_MAX_LINES)
    const within = `${many(3)}${own}`
    expect(fitMemoryBudget(within, undefined, '2026-10-21')).toMatchObject({
      text: own,
      moved: many(3).trim().split('\n'),
      over: false,
    })
    const beyond = `${many(3)}${own}- mine\n`
    expect(fitMemoryBudget(beyond, undefined, '2026-10-21')).toEqual({
      text: beyond,
      moved: [],
      movedIndices: [],
      kept: undefined,
      over: true,
    })
    expect(fitMemoryBudget(within, 1, '2026-10-21')).toMatchObject({ moved: [], over: true })
  })

  it('puts the line it keeps last when it would not load where it is', () => {
    const [first, second] = many(2).trim().split('\n')
    const own = '- mine\n'.repeat(MEMORY_MAX_LINES + 50)
    const fitted = fitMemoryBudget(`${many(2)}${own}`, 1, '2026-10-21')
    expect(fitted).toEqual({
      text: `${first}\n${own}${second}\n`,
      moved: [],
      movedIndices: [],
      kept: MEMORY_MAX_LINES + 51,
      over: true,
    })
    expect(loadedMemory(fitted.text, '2026-10-21').text.split('\n')).toContain(second)
    const low = fitMemoryBudget(`${own}${many(2)}`, MEMORY_MAX_LINES + 50, '2026-10-21')
    expect(low).toMatchObject({ text: `${own}${many(2)}`, kept: MEMORY_MAX_LINES + 50 })
  })

  it('loads the newest whole lines and counts the rest', () => {
    const all = many(MEMORY_MAX_LINES + 3)
      .trim()
      .split('\n')
    const { text, dropped } = loadedMemory(`${all.join('\n')}\n`, '2026-10-21')
    expect(text.trim().split('\n')).toEqual(all.slice(3))
    expect(dropped).toBe(3)
    const wide = Array.from(
      { length: Math.ceil(MEMORY_MAX_BYTES / 1000) + 5 },
      (_, i) => `- line ${i} ${'x'.repeat(999)}`,
    )
    const loaded = loadedMemory(wide.join('\n'), '2026-10-21')
    expect(new TextEncoder().encode(loaded.text).length).toBeLessThanOrEqual(MEMORY_MAX_BYTES)
    expect(loaded.text.trim().split('\n')).toEqual(wide.slice(loaded.dropped))
    expect(loaded.dropped).toBeGreaterThan(0)
  })

  it('loads a memory of exactly the byte limit whole, and not one byte more', () => {
    const half = Math.floor(MEMORY_MAX_BYTES / 2)
    const exact = `-${'x'.repeat(half - 2)}\n-${'x'.repeat(MEMORY_MAX_BYTES - half - 2)}\n`
    expect(new TextEncoder().encode(exact)).toHaveLength(MEMORY_MAX_BYTES)
    expect(loadedMemory(exact, '2026-10-21')).toEqual({ text: exact, dropped: 0 })
    expect(loadedMemory(`${exact.trimEnd()}x\n`, '2026-10-21').dropped).toBe(1)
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
    expect(() => sinceDate('2026-02-30', new Date(2026, 9, 21))).toThrow(/calendar|date/i)
  })

  it('names topics safely', () => {
    expect(topicName('customers.md')).toBe('customers')
    expect(() => topicName('archive')).toThrow()
    expect(() => topicName('../x')).toThrow()
  })
})

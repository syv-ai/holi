/**
 * The desk's slash commands: the menu's verbs, and each command read from
 * what is typed, or what is wrong with it.
 */
import { describe, expect, it } from 'vitest'
import { parseSlash, slashMatches, takesMore } from '../shared/slash'

describe('slash commands', () => {
  const is = {
    item: (id: string) => id === 'mail:t1',
    time: (t: string) => ['3h', 'tomorrow', 'monday'].includes(t),
  }

  it('offers the verbs that start with what is typed, until a space', () => {
    expect(slashMatches('/').map((c) => c.verb)).toEqual([
      'snooze',
      'wake',
      'done',
      'correct',
      'dash',
      'next',
    ])
    expect(slashMatches('/d').map((c) => c.verb)).toEqual(['done', 'dash'])
    expect(slashMatches('/done ')).toEqual([])
    expect(slashMatches('done')).toEqual([])
  })

  it('reads a snooze until a time, an item, a person or an event', () => {
    expect(parseSlash('/snooze tomorrow', is)).toEqual({ verb: 'snooze', until: 'tomorrow' })
    expect(parseSlash('/snooze until monday', is)).toEqual({ verb: 'snooze', until: 'monday' })
    expect(parseSlash('/snooze until mail:t1', is)).toEqual({
      verb: 'snooze',
      untilItem: 'mail:t1',
    })
    expect(parseSlash('/snooze until @Simon', is)).toEqual({
      verb: 'snooze',
      untilPerson: 'Simon',
    })
    expect(parseSlash('/snooze until we have a signed contract', is)).toEqual({
      verb: 'snooze',
      untilEvent: 'we have a signed contract',
    })
    expect(parseSlash('/snooze', is)).toMatchObject({ verb: 'wrong' })
    expect(parseSlash('/snooze someday', is)).toMatchObject({ verb: 'wrong' })
  })

  it('reads done with a why, or a note', () => {
    expect(parseSlash('/done', is)).toEqual({ verb: 'done' })
    expect(parseSlash('/done not mine', is)).toEqual({ verb: 'done', why: 'not-mine' })
    expect(parseSlash('/done Simon sent it', is)).toEqual({ verb: 'done', note: 'Simon sent it' })
  })

  it('reads dash and next, and says what is not one', () => {
    expect(parseSlash('/dash', is)).toEqual({ verb: 'dash' })
    expect(parseSlash('/dash use the csv', is)).toEqual({ verb: 'dash', prompt: 'use the csv' })
    expect(parseSlash('/next', is)).toEqual({ verb: 'next' })
    expect(parseSlash('/pin', is)).toMatchObject({ verb: 'wrong' })
    expect(parseSlash('snooze it', is)).toBeNull()
  })

  it('reads wake, and a correction of whose turn it is or its next step', () => {
    expect(parseSlash('/wake', is)).toEqual({ verb: 'wake' })
    expect(parseSlash('/correct ball me', is)).toEqual({ verb: 'correct', ball: 'me' })
    expect(parseSlash('/correct ball Me', is)).toEqual({ verb: 'correct', ball: 'me' })
    expect(parseSlash('/correct ball @Simon', is)).toEqual({ verb: 'correct', ball: 'Simon' })
    expect(parseSlash('/correct ball Anna Berg', is)).toEqual({
      verb: 'correct',
      ball: 'Anna Berg',
    })
    expect(parseSlash('/correct next send Simon the offer', is)).toEqual({
      verb: 'correct',
      next: 'send Simon the offer',
    })
    expect(parseSlash('/correct', is)).toMatchObject({ verb: 'wrong' })
    expect(parseSlash('/correct ball', is)).toMatchObject({ verb: 'wrong' })
    expect(parseSlash('/correct it is mine', is)).toMatchObject({ verb: 'wrong' })
  })

  it('says which verbs take more after them', () => {
    expect(takesMore('snooze')).toBe(true)
    expect(takesMore('correct')).toBe(true)
    expect(takesMore('wake')).toBe(false)
    expect(takesMore('done')).toBe(false)
  })
})

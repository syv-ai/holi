/**
 * Every line of a case's log says where it took place, as a link at its end
 * in the note: kept only when main can stand behind the place the keeper
 * named, read back from the note, and opened by what it is.
 */
import { describe, expect, it } from 'vitest'
import { editCase, logLine } from '../shared/cases'
import { itemPlace, placeFor, placeSource, targetOf } from '../shared/log-place'
import type { Item } from '../shared/rank'

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  signalId: id,
  source: 'mail',
  kind: 'message',
  title: id,
  reason: 'r',
  tier: 5,
  pinned: false,
  version: 'v',
  at: '2026-11-24T08:00:00Z',
  ...over,
})

describe('the place the keeper names', () => {
  const shown = [
    item('github:PR_1', {
      source: 'github',
      kind: 'review',
      url: 'https://github.com/syv/a/pull/1',
    }),
    item('chats:s1~0', { signalId: 'chats:s1~0', source: 'chats', kind: 'follow-up' }),
    item('meetings:Meetings/Kombit.meeting', {
      source: 'meetings',
      kind: 'action-point',
      path: 'Meetings/Kombit.meeting',
    }),
  ]
  const gone = [{ id: 'dash:d1', title: 'Fix login' }]

  it.each([
    // An item it was shown, by where it lives.
    ['github:PR_1', { label: 'Pull request', href: 'https://github.com/syv/a/pull/1' }],
    ['chats:s1~0', { label: 'Conversation', href: 'chats:s1' }],
    ['meetings:Meetings/Kombit.meeting', { label: 'Meeting', href: 'Meetings/Kombit.meeting' }],
    // One of the case's that went, a thread or event by its id, a vault file.
    ['dash:d1', { label: 'Dash task', href: 'dash:d1' }],
    ['mail:18c2ab', { label: 'Mail', href: 'mail:18c2ab' }],
    ['calendar:e9', { label: 'Calendar', href: 'calendar:e9' }],
    ['Notes/Plan.md', { label: 'Note', href: 'Notes/Plan.md' }],
    // Nothing main cannot stand behind.
    ['https://example.com/x', null],
    ['dash:d9', null],
    ['../secret.md', null],
    ['mail:a b', null],
  ])('%s', (where, place) => {
    expect(placeFor(where, shown, gone)).toEqual(place)
  })
})

describe('a place in the note', () => {
  const NOTE = '---\ncase: open\n---\n# Case\n\n## Log\n\n- 2026-11-24 · Brian → me: Asked.\n'

  it('ends the line it took place for, and reads back', () => {
    const text = editCase(NOTE, {
      log: [
        {
          date: '2026-11-26',
          text: 'me → Brian: Sent it.',
          place: { label: 'Meeting', href: 'Meetings/Kombit (1).meeting' },
        },
      ],
      placed: [
        { line: '2026-11-24 · Brian → me: Asked.', place: { label: 'Mail', href: 'mail:t1' } },
      ],
    })
    expect(text).toContain('- 2026-11-24 · Brian → me: Asked. · [Mail](mail:t1)\n')
    expect(text).toContain(
      '- 2026-11-26 · me → Brian: Sent it. · [Meeting](Meetings/Kombit%20%281%29.meeting)',
    )
    expect(
      logLine('2026-11-26 · me → Brian: Sent it. · [Meeting](Meetings/Kombit%20%281%29.meeting)'),
    ).toEqual({
      date: '2026-11-26',
      from: 'me',
      to: 'Brian',
      text: 'Sent it.',
      place: { label: 'Meeting', href: 'Meetings/Kombit (1).meeting' },
    })
  })

  it('gives a line a place once, never a second', () => {
    const once = editCase(NOTE, {
      placed: [
        { line: '2026-11-24 · Brian → me: Asked.', place: { label: 'Mail', href: 'mail:t1' } },
      ],
    })
    const twice = editCase(once, {
      placed: [
        {
          line: '2026-11-24 · Brian → me: Asked. · [Mail](mail:t1)',
          place: { label: 'Mail', href: 'mail:t2' },
        },
      ],
    })
    expect(twice).toBe(once)
  })
})

it('opens each place by what it is, in its source’s colour', () => {
  expect(targetOf('mail:sent:t1')).toEqual({ kind: 'mail', thread: 't1' })
  expect(targetOf('dash:d1')).toEqual({ kind: 'dash', task: 'd1' })
  expect(targetOf('chats:s1~2')).toEqual({ kind: 'conversation', session: 's1' })
  expect(targetOf('notes:Notes/Plan.md#ab12:0')).toEqual({ kind: 'path', path: 'Notes/Plan.md' })
  expect(targetOf('github:PR_9')).toEqual({ kind: 'item', id: 'github:PR_9' })
  expect(targetOf('/etc/passwd')).toBeNull()
  expect(placeSource({ label: 'Pull request', href: 'https://github.com/syv/a/pull/1' })).toBe(
    'github',
  )
  expect(placeSource({ label: 'Meeting', href: 'Meetings/Kombit.meeting/minutes.md' })).toBe(
    'meetings',
  )
  expect(itemPlace(item('calendar:e1', { source: 'calendar', kind: 'invite' }))).toEqual({
    label: 'Calendar',
    href: 'calendar:e1',
  })
})

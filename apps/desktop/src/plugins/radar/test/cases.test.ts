/**
 * A case is a note in the vault: read back field by field, changed without
 * touching what the person wrote, and whose turn it is worked out from its
 * open items first and the keeper's reading when that is newer.
 */
import { describe, expect, it } from 'vitest'
import { ballOf, caseViews, editCase, logLine, newCaseText, parseCase } from '../shared/cases'
import type { Item } from '../shared/rank'

const item = (over: Partial<Item>): Item => ({
  id: 'x',
  signalId: 'x',
  source: 'mail',
  kind: 'message',
  title: 'x',
  reason: 'r',
  tier: 5,
  pinned: false,
  version: 'v',
  at: '2026-11-24T08:00:00Z',
  ...over,
})

const FILE = `---
case: open
project: Memoctopus
items:
  - id: mail:a
    title: Login via Intra?
  - id: dash:t1
    title: Rollekatalog branch
ball:
  on: them
  who: Brian
  why: Brian checks the setup with Chris.
  since: 2026-11-26
  at: 2026-11-30T10:00:00.000Z
---

# Rollekatalog

Roles in Memoctopus from the rollekatalog.

## Done when

- [x] Login via Intra confirmed
- [ ] Roles mapped

My own note, kept.

## Log

- 2026-11-24 · Meeting with Kombit.
`

describe('a case file', () => {
  it('reads its fields, steps and log', () => {
    const c = parseCase('Radar/cases/rollekatalog.md', FILE)
    expect(c).toEqual({
      path: 'Radar/cases/rollekatalog.md',
      title: 'Rollekatalog',
      project: 'Memoctopus',
      done: false,
      summary: 'Roles in Memoctopus from the rollekatalog.',
      items: [
        { id: 'mail:a', title: 'Login via Intra?' },
        { id: 'dash:t1', title: 'Rollekatalog branch' },
      ],
      ball: {
        on: 'them',
        who: 'Brian',
        why: 'Brian checks the setup with Chris.',
        since: '2026-11-26',
        at: '2026-11-30T10:00:00.000Z',
      },
      steps: [
        { text: 'Login via Intra confirmed', done: true },
        { text: 'Roles mapped', done: false },
      ],
      log: ['2026-11-24 · Meeting with Kombit.'],
    })
  })

  it('takes its title from the file name when it has no heading, and leaves out a wrong ball', () => {
    const c = parseCase('Radar/cases/outlook.md', '---\nball:\n  on: maybe\n---\nText.\n')
    expect(c.title).toBe('outlook')
    expect(c.ball).toBeUndefined()
    expect(c.steps).toEqual([])
  })

  it('is written new with its items and steps, and reads back the same', () => {
    const text = newCaseText({
      title: 'Outlook add-in',
      project: 'Memoctopus',
      summary: 'The add-in for meetings.',
      items: [{ id: 'github:pr:1', title: 'Add-in PR' }],
      steps: ['Add-in installs', 'Customer signs off'],
      today: '2026-12-01',
    })
    const c = parseCase('Radar/cases/outlook-add-in.md', text)
    expect(c.title).toBe('Outlook add-in')
    expect(c.items).toEqual([{ id: 'github:pr:1', title: 'Add-in PR' }])
    expect(c.steps.map((s) => s.text)).toEqual(['Add-in installs', 'Customer signs off'])
    expect(c.log).toEqual(["2026-12-01 · Case started from Radar's suggestion."])
  })

  it('changes only what it is told, the person’s own lines kept', () => {
    const next = editCase(FILE, {
      add: [{ id: 'mail:b', title: 'Referat' }],
      remove: ['dash:t1'],
      tick: ['roles mapped'],
      steps: ['Customer signs off', 'Login via Intra confirmed'],
      log: [{ date: '2026-12-01', text: 'Brian → me: Login only via Intra.' }],
      ball: {
        on: 'me',
        from: 'Brian',
        why: 'Brian answered; write the referat.',
        at: '2026-12-01T09:00:00Z',
      },
    })
    const c = parseCase('p', next)
    expect(c.items.map((i) => i.id)).toEqual(['mail:a', 'mail:b'])
    expect(c.steps).toEqual([
      { text: 'Login via Intra confirmed', done: true },
      { text: 'Roles mapped', done: true },
      { text: 'Customer signs off', done: false },
    ])
    expect(c.log.at(-1)).toBe('2026-12-01 · Brian → me: Login only via Intra.')
    expect(c.ball).toEqual({
      on: 'me',
      from: 'Brian',
      why: 'Brian answered; write the referat.',
      at: '2026-12-01T09:00:00Z',
    })
    expect(next).toContain('My own note, kept.')
    expect(next).toContain('Roles in Memoctopus from the rollekatalog.')
  })

  it('makes the sections it needs, steps before the log', () => {
    const next = editCase('---\ncase: open\n---\n\n# Bare\n', {
      steps: ['One'],
      log: [{ date: '2026-12-01', text: 'Started' }],
    })
    expect(next).toBe(
      '---\ncase: open\n---\n\n# Bare\n\n## Done when\n\n- [ ] One\n\n## Log\n\n- 2026-12-01 · Started\n',
    )
    expect(editCase(next, { done: true }).startsWith('---\ncase: done\n---\n')).toBe(true)
  })
})

describe('whose turn it is', () => {
  const c = parseCase('p', FILE)

  it('is mine when an open item waits on me that the keeper has not read', () => {
    const open = [
      item({
        id: 'mail:a',
        title: 'Login via Intra?',
        who: 'Brian',
        reason: 'Brian is waiting, for 1 day',
        at: '2026-12-01T08:00:00Z',
      }),
    ]
    expect(ballOf(c, open, [])).toEqual({
      on: 'me',
      from: 'Brian',
      why: 'Login via Intra?: Brian is waiting, for 1 day',
      since: '2026-12-01',
      by: 'rule',
    })
  })

  it('is theirs when what is open waits on them, an agent at work included', () => {
    const { ball: _kept, ...unread } = c
    const open = [
      item({
        id: 'dash:t1',
        source: 'dash',
        kind: 'dash-task',
        title: 'Branch',
        reason: 'Working',
        at: '2026-12-01T08:00:00Z',
        dash: { task: 't1', state: 'working' },
      }),
    ]
    expect(ballOf(unread, open, [])).toMatchObject({
      on: 'them',
      who: 'An agent in Dash',
      from: 'me',
      by: 'rule',
    })
    // An agent of the person's moving since the keeper read it is no reason
    // to guess instead: the keeper's reading stands.
    expect(ballOf(c, open, [])).toMatchObject({ on: 'them', who: 'Brian', by: 'keeper' })
  })

  it("is the keeper's reading when it is newer than every change", () => {
    const open = [item({ id: 'mail:a', at: '2026-11-29T08:00:00Z' })]
    expect(ballOf(c, open, [])).toMatchObject({ on: 'them', who: 'Brian', by: 'keeper' })
    // An item that closed after it read the case makes it old.
    expect(ballOf(c, [], [{ at: '2026-12-01T00:00:00Z' }])).toMatchObject({ by: 'unknown' })
  })

  it('is nobody’s when the case is done', () => {
    expect(ballOf({ ...c, done: true }, [item({})], []).on).toBe('none')
  })
})

it('dates a case by the last thing that happened in it', () => {
  const c = parseCase(
    'Radar/cases/a.md',
    '---\nitems: [\"mail:x\", \"mail:y\"]\n---\n# A\n\n## Log\n\n- 2026-11-20 · Asked.\n',
  )
  const [view] = caseViews(
    [c],
    [item({ id: 'mail:y', signalId: 'mail:y', at: '2026-11-25T08:00:00Z' })],
    [{ id: 'mail:x', at: '2026-11-28T09:30:00.000Z' }],
  )
  expect(view!.updated).toBe('2026-11-28T09:30:00.000Z')
})

it('lists the cases with their open and gone items, those waiting on me first', () => {
  const a = parseCase('Radar/cases/a.md', '---\nitems: [mail:x]\n---\n# A\n')
  const b = parseCase('Radar/cases/b.md', '---\nitems: [mail:y]\n---\n# B\n')
  const views = caseViews(
    [a, b],
    [item({ id: 'mail:y#0', signalId: 'mail:y', project: 'P', at: '2026-12-01T08:00:00Z' })],
    [{ id: 'mail:x', at: '2026-11-30T08:00:00Z' }],
  )
  expect(views.map((v) => [v.title, v.turn.on, v.open.length, v.gone.length, v.project])).toEqual([
    ['B', 'me', 1, 0, 'P'],
    ['A', 'none', 0, 1, undefined],
  ])
})

it('counts a message that closed as a change to the case that linked its asks', () => {
  // The keeper read it as mine; then I answered, and the thread's asks went.
  const c = parseCase(
    'Radar/cases/a.md',
    '---\nitems: [\"mail:t#2\"]\nball:\n  on: me\n  why: Chris asks.\n  at: 2026-12-03T11:50:00.000Z\n---\n# A\n',
  )
  const [view] = caseViews([c], [], [{ id: 'mail:t', at: '2026-12-03T11:58:00.000Z' }])
  expect(view!.turn.by).toBe('unknown')
})

it('reads a log line as a pass of the ball when it is one', () => {
  expect(logLine('2026-11-24 · Brian → me: Asked whether login is only via Intra')).toEqual({
    date: '2026-11-24',
    from: 'Brian',
    to: 'me',
    text: 'Asked whether login is only via Intra',
  })
  expect(logLine("2026-12-01 · Case started from Radar's suggestion.")).toEqual({
    date: '2026-12-01',
    text: "Case started from Radar's suggestion.",
  })
})

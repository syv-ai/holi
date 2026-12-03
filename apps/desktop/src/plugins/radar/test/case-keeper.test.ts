/**
 * The case keeper reads a case again only when its items changed, may look
 * things up but never write, and its answer lands in the case's file: the
 * ball as of when it started, items it was shown, steps and a log line,
 * each with where it took place when main can stand behind it.
 */
import { describe, expect, it } from 'vitest'
import type { JsonFileStore } from '../../../main/plugin-api'
import { createKeeper } from '../main/case-keeper'
import { parseKeep } from '../shared/case-keep'
import { caseViews, parseCase, type CaseChange } from '../shared/cases'
import type { Item } from '../shared/rank'
import { EMPTY_STATE, type RadarState } from '../shared/signal'

const NOW = Date.parse('2026-12-01T10:00:00Z')

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  signalId: id,
  source: 'mail',
  kind: 'message',
  title: `Item ${id}`,
  reason: 'r',
  tier: 5,
  pinned: false,
  version: 'v1',
  at: '2026-11-30T08:00:00Z',
  project: 'Memoctopus',
  ...over,
})

const CASE = parseCase(
  'Radar/cases/rollekatalog.md',
  '---\nproject: Memoctopus\nitems:\n  - id: a\n    title: Item a\n---\n# Rollekatalog\n\n## Done when\n\n- [ ] Login confirmed\n',
)

function setup(items: Item[] = [item('a'), item('b')]) {
  let value: RadarState = EMPTY_STATE
  const store: JsonFileStore<RadarState> = {
    read: async () => value,
    update: async (change) => (value = await change(value)),
  }
  const launches: { prompt: string; allow: string[]; deny: string[] }[] = []
  const writes: [string, CaseChange][] = []
  let now = NOW
  let list = items
  const keeper = createKeeper({
    store,
    input: async () => ({ cases: caseViews([CASE], list, []), items: list }),
    write: async (path, change) => {
      writes.push([path, change])
    },
    launch: async (args) => {
      launches.push(args)
      return { ok: true, sessionId: `run${launches.length}` }
    },
    stop: async () => undefined,
    provider: async () => 'claude',
    model: async () => '',
    now: () => now,
    changed: () => undefined,
    log: () => undefined,
  })
  return {
    keeper,
    launches,
    writes,
    state: () => value,
    tick: (ms: number) => (now += ms),
    set: (next: Item[]) => (list = next),
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('the case keeper', () => {
  it('reads a case when its items changed, and writes what it answers into the file', async () => {
    const t = setup()
    t.keeper.kick()
    await settle()
    expect(t.launches).toHaveLength(0) // the sources are read first
    t.tick(6 * 60_000)
    t.keeper.kick()
    await settle()
    expect(t.launches).toHaveLength(1)
    const run = t.launches[0]!
    expect(run.prompt).toContain('Radar/cases/rollekatalog.md')
    expect(run.prompt).toContain('Item b') // may belong to it
    expect(run.allow).toContain('Bash(holi radar keep:*)')
    expect(run.deny).toEqual(expect.arrayContaining(['Edit', 'Write', 'WebFetch']))

    await expect(t.keeper.answer('someone-else', '{}')).rejects.toThrow('only Radar')
    t.tick(60_000)
    await t.keeper.answer(
      'run1',
      JSON.stringify({
        cases: [
          {
            path: 'Radar/cases/rollekatalog.md',
            ball: { on: 'me', why: 'Brian asked on 30 Nov; no reply yet.', since: '2026-11-30' },
            add: ['b', 'ghost'],
            tick: ['Login confirmed'],
            log: [
              '2026-11-30 | Brian → me: Asked about login. | mail:t42',
              // A web address of the keeper's own is never kept.
              '2026-11-30 | me → Brian: Sent the setup. | https://example.com/x',
              'Read the case.',
            ],
            placed: [
              { line: '2026-11-24 · Brian → me: Asked.', at: 'Meetings/Kombit.meeting' },
              { line: '2026-11-25 · me → Brian: Sent.', at: 'github:zz' },
            ],
          },
        ],
      }),
    )
    expect(t.writes).toEqual([
      [
        'Radar/cases/rollekatalog.md',
        {
          add: [{ id: 'b', title: 'Item b' }],
          remove: [],
          tick: ['Login confirmed'],
          steps: [],
          log: [
            {
              date: '2026-11-30',
              text: 'Brian → me: Asked about login.',
              place: { label: 'Mail', href: 'mail:t42' },
            },
            { date: '2026-11-30', text: 'me → Brian: Sent the setup.' },
            // Undated, it is dated the day it was read.
            { date: '2026-12-01', text: 'Read the case.' },
          ],
          // An item it was never shown is no place.
          placed: [
            {
              line: '2026-11-24 · Brian → me: Asked.',
              place: { label: 'Meeting', href: 'Meetings/Kombit.meeting' },
            },
          ],
          // As of when it started, so a mail that came while it read is newer.
          ball: {
            on: 'me',
            why: 'Brian asked on 30 Nov; no reply yet.',
            since: '2026-11-30',
            at: new Date(NOW + 6 * 60_000).toISOString(),
          },
        },
      ],
    ])

    // Nothing changed: not read again, even after a while.
    t.tick(60 * 60_000)
    t.keeper.kick()
    await settle()
    expect(t.launches).toHaveLength(1)
    // A new mail in its project: read again.
    t.set([item('a'), item('b'), item('c')])
    t.keeper.kick()
    await settle()
    expect(t.launches).toHaveLength(2)
  })

  it('reads one case at once when the person asks', async () => {
    const t = setup()
    t.keeper.kick('Radar/cases/rollekatalog.md')
    await settle()
    expect(t.launches).toHaveLength(1)
  })

  it('reads a case asked for while it runs as soon as that run ends', async () => {
    const t = setup()
    t.keeper.kick('Radar/cases/rollekatalog.md')
    await settle()
    t.keeper.kick('Radar/cases/rollekatalog.md') // a mail of it was answered meanwhile
    await settle()
    expect(t.launches).toHaveLength(1)
    t.keeper.turnEnded('run1')
    await settle()
    await settle()
    expect(t.launches).toHaveLength(2)
    // Asked for once, read once.
    t.keeper.turnEnded('run2')
    await settle()
    await settle()
    expect(t.launches).toHaveLength(2)
  })
})

it('keeps only what names a case it was given and an item it was shown', () => {
  const given = new Map([
    ['Radar/cases/a.md', { ids: new Set(['x', 'y']), linked: new Set(['x']) }],
  ])
  expect(
    parseKeep(
      JSON.stringify({
        cases: [
          {
            path: 'Radar/cases/a.md',
            ball: { on: 'them', who: 'Brian', why: 'He checks it.', since: 'Monday' },
            add: ['x', 'y', 'z'],
            remove: ['x', 'y'],
          },
          { path: 'Radar/cases/other.md', ball: { on: 'me', why: 'w' } },
        ],
      }),
      given,
    ),
  ).toEqual([
    {
      path: 'Radar/cases/a.md',
      ball: { on: 'them', who: 'Brian', why: 'He checks it.' },
      add: ['y'],
      remove: ['x'],
      tick: [],
      steps: [],
      log: [],
      placed: [],
    },
  ])
  expect(() => parseKeep('nope', given)).toThrow('not JSON')
})

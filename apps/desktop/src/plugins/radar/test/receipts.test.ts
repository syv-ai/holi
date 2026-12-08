/**
 * Receipts (docs/features/radar.md, Receipts): a change asked with `by` is
 * kept, read back newest first, and undone to exactly what the item was,
 * files included; and the verbs an agent needs: corrections, questions for
 * the person, a short list and the help.
 */
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { JsonFileStore } from '../../../main/plugin-api'
import { radarCapabilities, type RadarCapabilityDeps } from '../main/capabilities'
import type { Collector } from '../main/collectors/types'
import { createRadar } from '../main/radar'
import { parseCase, type CaseChange, type CaseFile } from '../shared/cases'
import { blockerOf, receiptsOf, type Action } from '../shared/receipts'
import { viewItems } from '../shared/rank'
import { EMPTY_STATE, type RadarState, type Signal } from '../shared/signal'

const NOW = Date.parse('2026-12-08T10:00:00Z')

async function memory(initial: RadarState): Promise<JsonFileStore<RadarState>> {
  let value = initial
  let queue: Promise<unknown> = Promise.resolve()
  return {
    read: async () => value,
    update(change) {
      const next = queue.then(async () => {
        value = await change(value)
        return value
      })
      queue = next.catch(() => undefined)
      return next
    },
  }
}

const sig = (id: string, over: Partial<Signal> = {}): Signal => ({
  id,
  source: 'github',
  kind: 'pull-request',
  title: id,
  at: new Date(NOW - 3_600_000).toISOString(),
  version: 'v1',
  ...over,
})

const CASE = parseCase(
  'Radar/cases/nationalmuseet-poc.md',
  '---\nitems:\n  - id: offer\n    title: offer\n---\n# Nationalmuseet POC\n',
)

const TASK = '---\nstatus: doing\n---\n\n# Svar Simon\n'

async function setup(
  signals: Signal[],
  extra: Partial<RadarState> = {},
  opts: { archived?: boolean } = {},
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'radar-receipts-')))
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  const read = (path: string) => readFile(join(root, path), 'utf8')
  const bySource: RadarState['signals'] = {}
  for (const s of signals) (bySource[s.source] ??= []).push(s)
  const store = await memory({ ...EMPTY_STATE, signals: bySource, ...extra })
  const calls: unknown[][] = []
  const files: CaseFile[] = [CASE]
  const radar = createRadar({
    store,
    collectors: [] as Collector[],
    triage: {
      kick: () => undefined,
      retry: async () => undefined,
      verdict: async () => ({ saved: 0, left: 0 }),
      turnEnded: () => undefined,
      status: () => ({ state: 'idle' as const }),
      dispose: () => undefined,
    },
    cases: async () => files,
    now: () => NOW,
    emit: () => undefined,
    notify: () => undefined,
    morningHour: async () => -1,
    log: () => undefined,
  })
  const caps = radarCapabilities({
    radar,
    now: () => NOW,
    cases: {
      list: async () => files,
      edit: async (path: string, change: CaseChange) => void calls.push(['case', path, change]),
    },
    completeTask: async (path: string) => {
      calls.push(['complete', path])
      await write(path, TASK.replace('doing', 'done'))
      return { was: 'doing', set: 'done' }
    },
    setTaskStatus: async (path: string, status: string) =>
      void calls.push(['status', path, status]),
    deleteTask: async (path: string) => void calls.push(['delete', path]),
    addTask: async () => {
      await write('Tasks/svar.local.md', TASK)
      return { path: 'Tasks/svar.local.md' }
    },
    dash: {
      restore: async (id: string) => {
        calls.push(['restore', id])
        return opts.archived ?? true
      },
      archive: async (task: string) => void calls.push(['archive', task]),
    },
  } as unknown as RadarCapabilityDeps)
  const run = async (name: keyof typeof caps, raw: unknown): Promise<unknown> => {
    const c = caps[name]
    return c.run({ root } as never, c.params(raw) as never)
  }
  const text = (name: keyof typeof caps, result: unknown): string =>
    (caps[name].text as (r: unknown) => string)(result)
  const lastReceipt = async () =>
    ((await run('radar.log', { limit: 1 })) as { entries: { id: string }[] }).entries[0]!
  return { store, radar, run, text, calls, lastReceipt, write, read }
}

describe('a receipt', () => {
  it('is kept only for a change asked with `by`, newest first', async () => {
    const { run } = await setup([sig('a'), sig('b')])
    await run('radar.pin', { id: 'a' })
    expect(await run('radar.log', {})).toEqual({ entries: [] })
    await run('radar.pin', { id: 'a', by: 'chat', scope: 'case:Radar/cases/nationalmuseet-poc.md' })
    await run('radar.drop', { id: 'b', by: 'you' })
    const { entries } = (await run('radar.log', {})) as { entries: Record<string, unknown>[] }
    expect(entries.map((e) => [e['verb'], e['by'], e['text'], e['undoable']])).toEqual([
      ['drop', 'you', 'Dropped “b”', true],
      ['pin', 'chat', 'Pinned “a”', true],
    ])
    expect(entries[1]).toMatchObject({
      scope: 'case:Radar/cases/nationalmuseet-poc.md',
      itemId: 'a',
    })
    // The undo details stay in the state, not in what is read back.
    expect(entries[0]).not.toHaveProperty('print')
  })

  it('refuses a by or a scope that is no such thing', async () => {
    const { run } = await setup([sig('a')])
    await expect(run('radar.pin', { id: 'a', by: 'agent' })).rejects.toThrow('by is you or chat')
    await expect(run('radar.pin', { id: 'a', scope: 'somewhere' })).rejects.toThrow('scope is')
  })
})

describe('undo', () => {
  it('puts a snoozed item back exactly as it was, its pin included', async () => {
    const pinned = { pinned: true as const, at: new Date(NOW - 5_000).toISOString() }
    const { run, store, lastReceipt } = await setup([sig('a')], { overrides: { a: pinned } })
    await run('radar.snooze', { id: 'a', until: '2d', by: 'chat' })
    expect((await store.read()).overrides['a']?.snoozedUntil).toBeDefined()
    const r = await lastReceipt()
    await run('radar.undo', { id: r.id })
    expect((await store.read()).overrides).toEqual({ a: pinned })
    await expect(run('radar.undo', { id: r.id })).rejects.toThrow('undone already')
  })

  it('opens a task file again with the status it had, and the close goes', async () => {
    const task = sig('tasks:Tasks/svar.local.md', {
      source: 'tasks',
      kind: 'task',
      title: 'Svar Simon',
      path: 'Tasks/svar.local.md',
    })
    const { run, calls, store, lastReceipt } = await setup([task])
    await run('radar.done', { id: task.id, by: 'chat', why: 'finished' })
    const r = await lastReceipt()
    await run('radar.undo', { id: r.id })
    expect(calls).toEqual([
      ['complete', 'Tasks/svar.local.md'],
      ['status', 'Tasks/svar.local.md', 'doing'],
    ])
    expect((await store.read()).closeNotes.map((n) => n.why)).toEqual(['finished'])
  })

  it('brings a closed item back, and its Dash task with it', async () => {
    const dash = sig('dash:d1', { source: 'dash', kind: 'dash-task', title: 'Portal' })
    const { run, calls, store, lastReceipt } = await setup([dash])
    await run('radar.done', { id: 'dash:d1', by: 'chat' })
    expect((await store.read()).closed.map((c) => c.id)).toEqual(['dash:d1'])
    await run('radar.undo', { id: (await lastReceipt()).id })
    const after = await store.read()
    expect(after.overrides).toEqual({})
    expect(after.closed).toEqual([])
    expect(calls).toEqual([
      ['archive', 'd1'],
      ['restore', 'dash:d1'],
    ])
  })

  it('takes away a task it added, with its placement', async () => {
    const { run, calls, store, lastReceipt } = await setup([], {
      placed: { 'tasks:Tasks/svar.local.md': 'Nationalmuseet' },
    })
    await run('radar.add', { title: 'Svar Simon', who: 'Simon', by: 'chat' })
    expect(await lastReceipt()).toMatchObject({ text: 'Added “Svar Simon”, Simon waits on it' })
    await run('radar.undo', { id: (await lastReceipt()).id })
    expect(calls).toEqual([['delete', 'Tasks/svar.local.md']])
    expect((await store.read()).placed).toEqual({})
  })

  it('takes back a link, and a wake', async () => {
    const until = new Date(NOW + 86_400_000).toISOString()
    const { run, store, lastReceipt } = await setup([sig('a'), sig('b'), sig('c')], {
      overrides: { c: { snoozedUntil: until, at: new Date(NOW).toISOString() } },
    })
    await run('radar.after', { id: 'a', on: 'b', by: 'chat' })
    expect((await store.read()).linked).toEqual({ a: ['b'] })
    await run('radar.undo', { id: (await lastReceipt()).id })
    expect((await store.read()).linked).toEqual({})

    await run('radar.wake', { id: 'c', by: 'chat' })
    expect(await lastReceipt()).toMatchObject({ text: 'Woke “c”' })
    expect((await store.read()).overrides['c']?.snoozedUntil).toBeUndefined()
    await run('radar.undo', { id: (await lastReceipt()).id })
    expect((await store.read()).overrides['c']?.snoozedUntil).toBe(until)
    await expect(run('radar.wake', { id: 'a' })).rejects.toThrow('not snoozed')
  })

  it('says when a change cannot be undone', async () => {
    const { run, lastReceipt } = await setup([sig('a')])
    await run('radar.plan', { ids: ['a'], by: 'chat' })
    await expect(run('radar.undo', { id: (await lastReceipt()).id })).rejects.toThrow(
      'cannot be undone',
    )
    await expect(run('radar.undo', { id: 'nope' })).rejects.toThrow('no receipt nope')
  })
})

describe('undo, while what it changed is still as Radar left it', () => {
  const task = sig('tasks:Tasks/svar.local.md', {
    source: 'tasks',
    kind: 'task',
    title: 'Svar Simon',
    path: 'Tasks/svar.local.md',
  })
  const box = sig('notes:Notes/plan.md#abcdef12:0', {
    source: 'notes',
    kind: 'checkbox',
    title: 'Send the offer',
    path: 'Notes/plan.md',
  })
  const NOTE = '# Plan\n\n- [ ] Send the offer\n- [ ] Book the room\n'

  it('does not reopen a task whose status changed since', async () => {
    const { run, calls, write, lastReceipt } = await setup([task])
    await run('radar.done', { id: task.id, by: 'chat' })
    await write('Tasks/svar.local.md', TASK.replace('doing', 'todo'))
    await expect(run('radar.undo', { id: (await lastReceipt()).id })).rejects.toThrow(
      'the task is todo now, not done as Radar left it',
    )
    expect(calls).toEqual([['complete', 'Tasks/svar.local.md']])
  })

  it('does not remove a task the person wrote in since it was added', async () => {
    const { run, calls, write, lastReceipt } = await setup([])
    await run('radar.add', { title: 'Svar Simon', by: 'chat' })
    await write('Tasks/svar.local.md', `${TASK}\nCall him first.\n`)
    await expect(run('radar.undo', { id: (await lastReceipt()).id })).rejects.toThrow(
      'changed since Radar added it',
    )
    expect(calls).toEqual([])
  })

  it('unticks a checkbox from a fingerprint and the line, not two copies of the note', async () => {
    const { run, store, write, read, lastReceipt } = await setup([box])
    await write('Notes/plan.md', NOTE)
    await run('radar.done', { id: box.id, by: 'chat' })
    expect(await read('Notes/plan.md')).toBe(NOTE.replace('[ ] Send', '[x] Send'))
    const kept = (await store.read()).actions.at(-1)!.file
    expect(kept).toEqual({
      kind: 'checkbox',
      path: 'Notes/plan.md',
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      line: 2,
      was: '- [ ] Send the offer',
    })
    await run('radar.undo', { id: (await lastReceipt()).id })
    expect(await read('Notes/plan.md')).toBe(NOTE)
  })

  it('refuses to untick a checkbox in a note edited since', async () => {
    const { run, write, lastReceipt } = await setup([box])
    await write('Notes/plan.md', NOTE)
    await run('radar.done', { id: box.id, by: 'chat' })
    await write('Notes/plan.md', `${NOTE}- [ ] One more\n`)
    await expect(run('radar.undo', { id: (await lastReceipt()).id })).rejects.toThrow(
      'the note changed since',
    )
  })

  it('still undoes a checkbox kept the older way, with the whole note', async () => {
    const ticked = NOTE.replace('[ ] Send', '[x] Send')
    const old: Action = {
      id: 'old1',
      at: new Date(NOW).toISOString(),
      by: 'chat',
      verb: 'done',
      text: 'Closed “Send the offer”',
      itemId: box.id,
      undoable: true,
      file: { kind: 'checkbox', path: 'Notes/plan.md', before: NOTE, after: ticked },
    }
    const { run, write, read } = await setup([box], { actions: [old] })
    await write('Notes/plan.md', ticked)
    await run('radar.undo', { id: 'old1' })
    expect(await read('Notes/plan.md')).toBe(NOTE)
  })

  it('archives a Dash task again when bringing it back had restored it', async () => {
    const dash = sig('dash:d1', { source: 'dash', kind: 'dash-task', title: 'Portal' })
    const { run, calls, lastReceipt } = await setup([dash])
    await run('radar.restore', { id: 'dash:d1', by: 'you' })
    await run('radar.undo', { id: (await lastReceipt()).id })
    expect(calls).toEqual([
      ['restore', 'dash:d1'],
      ['archive', 'd1'],
    ])
  })

  it('leaves a Dash task alone that bringing it back found in the list', async () => {
    const dash = sig('dash:d1', { source: 'dash', kind: 'dash-task', title: 'Portal' })
    const { run, calls, lastReceipt } = await setup([dash], {}, { archived: false })
    await run('radar.restore', { id: 'dash:d1', by: 'you' })
    await run('radar.undo', { id: (await lastReceipt()).id })
    expect(calls).toEqual([['restore', 'dash:d1']])
  })
})

describe('an older change', () => {
  it('waits until a later change to the same item is undone', async () => {
    const { run, store, lastReceipt } = await setup([sig('a'), sig('b')])
    await run('radar.pin', { id: 'a', by: 'chat' })
    const pin = await lastReceipt()
    await run('radar.pin', { id: 'b', by: 'chat' })
    await run('radar.after', { id: 'a', on: 'b', by: 'chat' })
    const link = await lastReceipt()
    const { entries } = (await run('radar.log', {})) as {
      entries: { id: string; blockedBy?: string }[]
    }
    expect(entries.map((e) => e.blockedBy)).toEqual([
      undefined,
      undefined,
      'Undo the later change first: “a” waits for “b”',
    ])
    await expect(run('radar.undo', { id: pin.id })).rejects.toThrow(
      'Undo the later change first: “a” waits for “b”',
    )
    expect((await store.read()).linked).toEqual({ a: ['b'] })
    await run('radar.undo', { id: link.id })
    await run('radar.undo', { id: pin.id })
    expect((await store.read()).overrides['a']).toBeUndefined()
    expect((await store.read()).linked).toEqual({})
  })
})

describe('blockerOf', () => {
  const action = (id: string, over: Partial<Action> = {}): Action => ({
    id,
    at: new Date(NOW).toISOString(),
    by: 'chat',
    verb: 'snooze',
    text: id,
    undoable: true,
    ...over,
  })

  it('names the newest later change to the same item or file still standing', () => {
    const log = [
      action('1', { itemId: 'tasks:T/a.md', file: { kind: 'task-added', path: 'T/a.md' } }),
      action('2', { itemId: 'x' }),
      action('3', { itemId: 'y', file: { kind: 'task-status', path: 'T/a.md', status: 'todo' } }),
      action('4', { itemId: 'tasks:T/a.md' }),
      action('5', { itemId: 'tasks:T/a.md', undone: true }),
      action('6', { itemId: 'tasks:T/a.md', undoable: false }),
    ]
    expect(blockerOf(log, '1')?.id).toBe('4')
    expect(blockerOf(log, '3')).toBeUndefined()
    expect(blockerOf(log, '2')).toBeUndefined()
    const read = receiptsOf(log, 10)
    expect(read.find((r) => r.id === '1')?.blockedBy).toBe('Undo the later change first: 4')
    expect(read.find((r) => r.id === '5')?.blockedBy).toBeUndefined()
  })
})

describe('a suggestion answered', () => {
  it('keeps a receipt only once the yes or the no happened', async () => {
    const box = sig('notes:Notes/plan.md#abcdef12:0', {
      source: 'notes',
      kind: 'checkbox',
      title: 'Send the offer',
      path: 'Notes/plan.md',
    })
    const close = (key: string) => ({
      kind: 'close' as const,
      key,
      id: box.id,
      version: 'v1',
      title: 'Send the offer',
      source: 'notes' as const,
      reason: 'Sent',
      at: new Date(NOW).toISOString(),
    })
    const { run, write } = await setup([box], {
      curation: {
        ...EMPTY_STATE.curation,
        proposals: [close('close:one'), close('close:two')],
      },
    })
    // The note has no such box: the close fails, and no yes is kept.
    await write('Notes/plan.md', '# Plan\n')
    await expect(run('radar.accept', { key: 'close:one', by: 'you' })).rejects.toThrow(
      'checkbox changed',
    )
    expect(await run('radar.log', {})).toEqual({ entries: [] })
    await run('radar.decline', { key: 'close:two', by: 'you' })
    const { entries } = (await run('radar.log', {})) as { entries: { text: string }[] }
    expect(entries.map((e) => e.text)).toEqual(['Said no to: Send the offer'])
  })
})

describe('a correction', () => {
  it('moves the ball and the next step, adds up, and is undone', async () => {
    const { run, radar, store, lastReceipt } = await setup([
      sig('offer', { blocking: true, who: 'Anna' }),
    ])
    await run('radar.correct', { id: 'offer', ball: 'Simon', by: 'chat' })
    await run('radar.correct', { id: 'offer', next: 'Wait for the board', by: 'chat' })
    expect((await store.read()).corrections['offer']).toMatchObject({
      ball: 'Simon',
      next: 'Wait for the board',
      version: 'v1',
    })
    const waiting = (await radar.payload()).view.waiting
    expect(waiting.map((i) => [i.id, i.who, i.origin])).toEqual([
      ['offer', 'Simon', 'your word · just now'],
    ])
    await run('radar.undo', { id: (await lastReceipt()).id })
    expect((await store.read()).corrections['offer']).toEqual({
      ball: 'Simon',
      version: 'v1',
      at: new Date(NOW).toISOString(),
    })
    await expect(run('radar.correct', { id: 'offer' })).rejects.toThrow('say whose turn')
  })

  it('on a case, keeps the ball as the keeper does, and undoes it', async () => {
    const { run, calls, lastReceipt } = await setup([sig('offer')])
    await run('radar.correct', { id: CASE.path, ball: 'me', by: 'chat' })
    expect(calls[0]).toEqual([
      'case',
      CASE.path,
      {
        ball: {
          on: 'me',
          why: 'Your word',
          since: '2026-12-08',
          at: new Date(NOW).toISOString(),
        },
      },
    ])
    await run('radar.undo', { id: (await lastReceipt()).id })
    expect(calls[1]).toEqual(['case', CASE.path, { ball: null }])
    await expect(run('radar.correct', { id: CASE.path, next: 'x' })).rejects.toThrow('--ball only')
  })
})

describe('a snooze until something happens, at the CLI', () => {
  it('reads --until-item, --until-person and words that name an event', async () => {
    const { run, store } = await setup([sig('a'), sig('b')])
    await run('radar.snooze', { id: 'a', 'until-item': 'b' })
    expect((await store.read()).overrides['a']?.waitFor).toEqual({ item: 'b' })
    await run('radar.snooze', { id: 'a', untilPerson: 'Simon' })
    expect((await store.read()).overrides['a']?.waitFor).toEqual({ person: 'Simon' })
    await run('radar.snooze', { id: 'a', until: 'we have a signed contract', by: 'chat' })
    expect((await store.read()).overrides['a']?.waitFor).toEqual({
      event: 'we have a signed contract',
    })
  })

  it('refuses a typo, two conditions, and an item waiting for itself', async () => {
    const { run } = await setup([sig('a'), sig('b')])
    await expect(run('radar.snooze', { id: 'a', until: 'tomorow' })).rejects.toThrow('not a time')
    await expect(
      run('radar.snooze', { id: 'a', until: '2d', untilPerson: 'Simon' }),
    ).rejects.toThrow('say one')
    await expect(run('radar.snooze', { id: 'a', untilItem: 'a' })).rejects.toThrow('itself')
  })
})

describe('a question for the person', () => {
  it('waits on the view until answered', async () => {
    const { run, radar } = await setup([sig('offer')])
    const { id } = (await run('radar.ask', {
      scope: 'case:Radar/cases/nationalmuseet-poc.md',
      question: 'Send the POC plan before or after the board?',
      itemId: 'offer',
    })) as { id: string }
    expect((await radar.payload()).view.asks).toEqual([
      {
        id,
        at: new Date(NOW).toISOString(),
        scope: 'case:Radar/cases/nationalmuseet-poc.md',
        question: 'Send the POC plan before or after the board?',
        itemId: 'offer',
      },
    ])
    await run('radar.answered', { id })
    expect((await radar.payload()).view.asks).toEqual([])
    await expect(run('radar.ask', { scope: 'x', question: 'q' })).rejects.toThrow('scope is')
  })
})

describe('what the agent reads', () => {
  it('help lists the verbs, the --why values and --by, not Radar’s own runs', async () => {
    const { run, text } = await setup([])
    const help = text('radar.help', await run('radar.help', {}))
    expect(help).toContain('holi radar snooze <id> [<until>]')
    expect(help).toContain('holi radar correct <id>')
    expect(help).toContain('holi radar undo <id>')
    expect(help).toContain('finished, not-mine, not-a-task, elsewhere, instead')
    expect(help).toContain('--by chat')
    expect(help).not.toContain('holi radar verdict')
  })

  it('a brief list stays under 8 KB with ids, and counts what it leaves out', async () => {
    const many = Array.from({ length: 300 }, (_, n) =>
      sig(`github:pr:${n}`, {
        title: `A long pull request title number ${n} `.repeat(4),
        who: 'Anna',
        ...(n % 2 === 0 ? { blocking: true } : { kind: 'follow-up' as const, waiting: true }),
      }),
    )
    const { run, text, radar } = await setup(many)
    const brief = text('radar.list', await run('radar.list', { brief: 'true' }))
    expect(brief.length).toBeLessThan(8_000)
    expect(brief).toContain('github:pr:')
    expect(brief).toMatch(/…and \d+ more/)
    expect(brief).toContain('holi radar help')
    const full = text('radar.list', await run('radar.list', {}))
    expect(full.length).toBeGreaterThan(brief.length)
    expect(viewItems((await radar.payload()).view)).toHaveLength(300)
  })
})

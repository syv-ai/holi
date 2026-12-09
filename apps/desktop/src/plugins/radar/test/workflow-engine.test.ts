/**
 * The workflows on this machine (docs/features/radar.md, Workflows): what a
 * pass reads, the steps it moves on, the internal steps it starts once and
 * marked before they are sent, the work it closes when merged, and the pull
 * request folded into the item it was made for. Dash and GitHub are fakes.
 */
import { describe, expect, it } from 'vitest'
import type { JsonFileStore } from '../../../main/plugin-api'
import type { PortHolder } from '../main/ports'
import { createRadar } from '../main/radar'
import type { Triage } from '../main/triage'
import { createFlows, flowWorld, type FlowWorld } from '../main/workflows'
import type { DoneLine } from '../shared/done-log'
import { ballCounts } from '../shared/next-up'
import { rank, viewItems, type Item } from '../shared/rank'
import { printOf, restorePrint } from '../shared/receipts'
import { EMPTY_STATE, type RadarState } from '../shared/signal'
import { reviewNonce, stepView, type Evidence } from '../shared/workflow'

const NOW = Date.parse('2026-12-08T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

function memory(start: RadarState): JsonFileStore<RadarState> & { value: () => RadarState } {
  let value = start
  return {
    value: () => value,
    read: async () => value,
    update: async (change) => {
      value = await change(value)
      return value
    },
  }
}

const issue: Item = {
  id: 'github:I1',
  signalId: 'github:I1',
  source: 'github',
  kind: 'issue',
  title: 'Fix the login',
  url: 'https://github.com/o/r/issues/1',
  reason: 'r',
  tier: 5,
  pinned: false,
  version: 'v1',
  at: iso(NOW - 86_400_000),
  repo: 'o/r',
  dash: { task: 'd1', state: 'idle' },
}

const prItem: Item = {
  ...issue,
  id: 'github:P7',
  signalId: 'github:P7',
  kind: 'pull-request',
  title: 'Fix the login (o/r#7)',
  url: 'https://github.com/o/r/pull/7',
  branch: 'fix-login',
  dash: undefined,
}

const openPr: NonNullable<Evidence['pr']> = {
  url: 'https://github.com/o/r/pull/7',
  number: 7,
  state: 'open',
  checks: 'passing',
  mine: true,
  headOid: 'abc',
}

function setup(
  over: {
    pr?: Evidence['pr']
    output?: string
    services?: Evidence['services']
    state?: Partial<RadarState>
    finish?: (item: Item, task: string | undefined, left?: string) => Promise<void>
    /** Who holds which port on this machine. */
    held?: Record<number, PortHolder>
    /** The Radar projects that map to a Dash project. */
    dashProjects?: readonly string[]
  } = {},
) {
  let now = NOW
  const store = memory({
    ...EMPTY_STATE,
    signals: {
      dash: [
        {
          id: 'dash:d1',
          source: 'dash',
          kind: 'dash-task',
          title: 'Fix the login',
          at: iso(NOW),
          version: 'idle|',
          dashState: 'idle',
          branch: 'fix-login',
          repo: 'o/r',
        },
      ],
    },
    // Started for the issue by Radar, and Dash read since.
    dashLinks: { 'github:I1': { task: 'd1', at: iso(NOW + 1000) } },
    health: { dash: { ok: iso(NOW + 2000), tried: iso(NOW + 2000) } },
    ...over.state,
  })
  const world = {
    pr: over.pr,
    output: over.output ?? ('' as string | Error),
    services: over.services ?? [],
  }
  const calls: unknown[][] = []
  const flows = createFlows({
    store,
    now: () => now,
    world: {
      prs: async (refs) => {
        calls.push([
          'prs',
          refs.map((r) => `${r.repo}@${'branch' in r ? r.branch : `#${r.number}`}`),
        ])
        return new Map(world.pr === undefined ? [] : refs.map((r) => [r.key, world.pr!]))
      },
      services: async () => world.services,
      changes: async () => true,
      output: async () => {
        calls.push(['output'])
        if (world.output instanceof Error) throw world.output
        return world.output
      },
      ask: async (task, text) => {
        // What the state says at the moment it is sent.
        calls.push([
          'ask',
          task,
          text.split('\n')[0],
          store.value().workflows['github:I1']?.started,
        ])
      },
      startService: async (task, label) => void calls.push(['start', task, label]),
      serviceOutput: async () => '',
      taskPath: async () => '/worktrees/d1',
      merge: async () => undefined,
    } as FlowWorld,
    ports: {
      holder: async (port) => over.held?.[port] ?? null,
      answers: async (port) => over.held?.[port] !== undefined,
    },
    finish:
      over.finish ??
      (async (item, task, left) =>
        void calls.push(['finish', item.id, task, ...(left === undefined ? [] : [left])])),
    ...(over.dashProjects === undefined
      ? {}
      : {
          dashProjects: async (projects: readonly string[]) => {
            calls.push(['dashProjects', [...projects]])
            return new Set(projects.filter((p) => over.dashProjects!.includes(p)))
          },
        }),
    log: (m) => calls.push(['log', m]),
  })
  return {
    store,
    flows,
    calls,
    world,
    later: (ms: number) => {
      now += ms
    },
  }
}

describe('a pass', () => {
  it('places an item at first sight and starts nothing then', async () => {
    const { flows, store, calls } = setup()
    expect(await flows.pass([issue])).toBe(true)
    expect(store.value().workflows['github:I1']).toMatchObject({ step: 'build' })
    expect(calls).toEqual([['prs', ['o/r@fix-login']]])
  })

  it('leaves plain work alone', async () => {
    const { flows, store } = setup()
    const mail = {
      ...issue,
      id: 'mail:1',
      signalId: 'mail:1',
      source: 'mail',
      kind: 'message',
    } as Item
    expect(await flows.pass([mail])).toBe(false)
    expect(store.value().workflows).toEqual({})
  })

  it('moves Build on, then starts the review once, marked before it is sent', async () => {
    const { flows, store, calls, later } = setup({
      services: [{ label: 'Frontend', running: false, live: false }],
    })
    await flows.pass([issue])
    later(60_000)
    await flows.pass([issue])
    const w = store.value().workflows['github:I1']!
    expect(w.step).toBe('review')
    const asks = calls.filter((c) => c[0] === 'ask')
    expect(asks).toEqual([
      ['ask', 'd1', expect.stringMatching(/^Review the work/), { review: w.started!.review }],
    ])
    // The next pass starts the preview, once; then nothing more.
    await flows.pass([issue])
    await flows.pass([issue])
    expect(calls.filter((c) => c[0] === 'ask')).toHaveLength(1)
    expect(calls.filter((c) => c[0] === 'start')).toEqual([['start', 'd1', 'Frontend']])
  })

  it('starts no preview on a port somebody else holds, and says so', async () => {
    const { flows, calls, later } = setup({
      services: [
        { label: 'Backend', port: 10300, running: false, live: false },
        { label: 'Frontend', port: 7473, running: false, live: false },
      ],
      held: { 10300: { pid: 49443, command: 'python3.1', cwd: '/worktrees/other' } },
    })
    await flows.pass([issue])
    later(60_000)
    await flows.pass([issue])
    await flows.pass([issue])
    expect(calls.filter((c) => c[0] === 'start')).toEqual([])
    expect(calls).toContainEqual([
      'log',
      expect.stringContaining('Port 10300 (Backend) is already in use'),
    ])
  })

  it('reads the verdict from the task and moves on to Test', async () => {
    const { flows, store, world, later } = setup()
    await flows.pass([issue])
    later(60_000)
    await flows.pass([issue])
    const nonce = reviewNonce(store.value().workflows['github:I1']!)
    world.output = `…\n⏺ RADAR-REVIEW ${nonce}: pass — ready`
    world.services = [{ label: 'Frontend', running: true, live: true }]
    await flows.pass([issue])
    expect(store.value().workflows['github:I1']).toMatchObject({ step: 'test' })
  })

  it('closes the work once when its pull request is merged', async () => {
    const { flows, store, calls, world } = setup({ pr: openPr })
    await flows.pass([issue])
    expect(store.value().workflows['github:I1']).toMatchObject({ step: 'merge', pr: 7 })
    world.pr = { ...openPr, state: 'merged' }
    await flows.pass([issue])
    await flows.pass([issue])
    expect(store.value().workflows['github:I1']).toMatchObject({ step: 'deploy' })
    expect(calls.filter((c) => c[0] === 'finish')).toEqual([['finish', 'github:I1', 'd1']])
    // The Merge step follows #7 by number from then on.
    expect(calls.filter((c) => c[0] === 'prs').at(-1)).toEqual(['prs', ['o/r@#7']])
  })

  it('never closes or archives anything for an old merged pull request on the branch', async () => {
    const { flows, store, calls } = setup({ pr: { ...openPr, state: 'merged' } })
    await flows.pass([issue])
    await flows.pass([issue])
    expect(store.value().workflows['github:I1']?.step).not.toBe('deploy')
    expect(calls.some((c) => c[0] === 'finish')).toBe(false)
  })

  it('leaves the item open, saying so, when the close fails', async () => {
    const { flows, store, world } = setup({
      pr: openPr,
      finish: async () => {
        throw new Error('Dash refused')
      },
    })
    await flows.pass([issue])
    world.pr = { ...openPr, state: 'merged' }
    await flows.pass([issue])
    expect(store.value().workflows['github:I1']).toMatchObject({
      step: 'deploy',
      note: { step: 'deploy', text: 'Merged, but Radar could not close it: Dash refused' },
    })
    expect(flows.flows([issue], store.value()).byItem.get('github:I1')).toMatchObject({
      ball: 'you',
    })
  })

  it('archives a Dash task once when two items on it finish', async () => {
    const { flows, calls, world } = setup({
      pr: openPr,
      state: {
        dashLinks: {
          'github:I1': { task: 'd1', at: iso(NOW + 1000) },
          'github:I2': { task: 'd1', at: iso(NOW + 1000) },
        },
      },
    })
    const twin = { ...issue, id: 'github:I2', signalId: 'github:I2' }
    await flows.pass([issue, twin])
    world.pr = { ...openPr, state: 'merged' }
    await flows.pass([issue, twin])
    expect(calls.filter((c) => c[0] === 'finish')).toEqual([
      ['finish', 'github:I1', 'd1'],
      ['finish', 'github:I2', undefined],
    ])
  })

  it('tells one Dash task the review once, though two items are on it', async () => {
    const { flows, store, calls, later } = setup({
      state: {
        dashLinks: {
          'github:I1': { task: 'd1', at: iso(NOW + 1000) },
          'github:I2': { task: 'd1', at: iso(NOW + 1000) },
        },
      },
    })
    const twin = { ...issue, id: 'github:I2', signalId: 'github:I2' }
    await flows.pass([issue, twin])
    later(60_000)
    await flows.pass([issue, twin])
    expect(calls.filter((c) => c[0] === 'ask')).toHaveLength(1)
    const w = store.value().workflows
    // The second follows the first's review, and reads the same verdict.
    expect(w['github:I2']?.started?.review).toBe(w['github:I1']?.started?.review)
  })

  it('never reviews a Dash session the person runs by hand, nor one on main', async () => {
    const own: Item = {
      ...issue,
      id: 'dash:d1',
      signalId: 'dash:d1',
      source: 'dash',
      kind: 'dash-task',
      branch: 'fix-login',
      dash: undefined,
      dashState: 'working',
    }
    const { flows, store, calls, later } = setup({ state: { dashLinks: {} } })
    // Placed, then seen at work, then at rest with work in it.
    await flows.pass([own])
    await flows.pass([own])
    later(60_000)
    await flows.pass([{ ...own, dashState: 'idle' }])
    await flows.pass([{ ...own, dashState: 'idle' }])
    expect(store.value().workflows['dash:d1']?.step).toBe('review')
    expect(calls.some((c) => c[0] === 'ask')).toBe(false)
    expect(
      flows.flows([{ ...own, dashState: 'idle' }], store.value()).byItem.get('dash:d1'),
    ).toMatchObject({ ball: 'you', action: { id: 'start-review' } })
    const onMain = { ...own, id: 'dash:d2', signalId: 'dash:d2', branch: 'main' }
    await flows.pass([onMain])
    expect(store.value().workflows['dash:d2']).toBeUndefined()
  })

  it('gives a Dash task another item’s work went to no workflow of its own', async () => {
    const task: Item = {
      ...issue,
      id: 'dash:d1',
      signalId: 'dash:d1',
      source: 'dash',
      kind: 'dash-task',
      branch: 'fix-login',
      dash: undefined,
    }
    const { flows, store } = setup()
    await flows.pass([task])
    expect(store.value().workflows['dash:d1']).toBeUndefined()
  })

  it('reads no verdict while the task works, and takes none from a terminal it cannot read', async () => {
    const { flows, store, calls, world, later } = setup()
    await flows.pass([issue])
    later(60_000)
    await flows.pass([issue])
    expect(store.value().workflows['github:I1']?.step).toBe('review')
    world.output = new Error('session not found')
    await flows.pass([issue])
    expect(store.value().workflows['github:I1']?.step).toBe('review')
    const reads = calls.filter((c) => c[0] === 'output').length
    // At work: its terminal is not read at all.
    const working = { ...issue, dash: { task: 'd1', state: 'working' as const } }
    await flows.pass([working])
    expect(calls.filter((c) => c[0] === 'output')).toHaveLength(reads)
  })
})

describe('a guessed workflow', () => {
  const task: Item = {
    id: 'tasks:t/export.md',
    signalId: 'tasks:t/export.md',
    source: 'tasks',
    kind: 'task',
    title: 'Fix the export endpoint',
    path: 't/export.md',
    reason: 'r',
    tier: 5,
    pinned: false,
    version: 'v1',
    at: iso(NOW - 86_400_000),
    project: 'Acme',
  }
  /** Everything Radar acts on: none of it may happen on a guess. */
  const acted = (calls: unknown[][]) =>
    calls.filter((c) => c[0] === 'ask' || c[0] === 'start' || c[0] === 'finish')

  it('is guessed at Build on the pass that makes it, and that pass does nothing else', async () => {
    const { flows, store, calls } = setup({ dashProjects: ['Acme'] })
    expect(await flows.pass([task])).toBe(true)
    expect(store.value().workflows[task.id]).toEqual({
      workflow: 'code-change',
      step: 'build',
      guessed: true,
      history: [{ step: 'build', at: iso(NOW), by: 'radar' }],
    })
    // Nothing read for it, nothing done.
    expect(calls.filter((c) => c[0] !== 'dashProjects')).toEqual([['prs', []]])
    const view = flows.flows([task], store.value()).byItem.get(task.id)
    expect(view).toMatchObject({ step: 'build', ball: 'you', guessed: true })
  })

  it('never starts, tells or closes anything after, even with a Dash task ready for review', async () => {
    const { flows, store, calls, later, world } = setup({
      dashProjects: ['Acme'],
      services: [{ label: 'Frontend', running: false, live: false }],
      state: { dashLinks: { 'tasks:t/export.md': { task: 'd1', at: iso(NOW + 1000) } } },
    })
    const sent: Item = { ...task, dash: { task: 'd1', state: 'idle' } }
    await flows.pass([sent])
    for (let n = 0; n < 4; n++) {
      later(60 * 60_000)
      world.pr = { ...openPr, state: n < 2 ? 'open' : 'merged' }
      await flows.pass([sent])
    }
    expect(store.value().workflows[task.id]).toMatchObject({ step: 'build', guessed: true })
    expect(acted(calls)).toEqual([])
  })

  it('is not guessed in a project with no Dash project, nor for work that is not code', async () => {
    const { flows, store, calls, later } = setup({ dashProjects: ['Other'] })
    const deck: Item = { ...task, id: 'tasks:t/deck.md', title: 'Prepare the board deck' }
    expect(await flows.pass([task, deck])).toBe(false)
    later(60_000)
    await flows.pass([task, deck])
    expect(store.value().workflows).toEqual({})
    // Which projects map to Dash is read once in a while, not every pass.
    expect(calls.filter((c) => c[0] === 'dashProjects')).toEqual([['dashProjects', ['Acme']]])
  })

  it('leaves alone work with a workflow stored: "not code work" sticks across sweeps', async () => {
    const plain = { workflow: 'plain' as const, step: 'build' as const, steered: { at: iso(NOW) } }
    const { flows, store, calls } = setup({
      dashProjects: ['Acme'],
      state: { workflows: { [task.id]: { ...plain, history: [] } } },
    })
    await flows.pass([task])
    await flows.pass([task])
    expect(store.value().workflows[task.id]).toMatchObject({ workflow: 'plain' })
    expect(calls.filter((c) => c[0] === 'dashProjects')).toEqual([])
  })

  it('is confirmed by a Send from Radar, which lets go of a hold too', async () => {
    const { flows, store } = setup({ dashProjects: ['Acme'] })
    await flows.pass([task])
    await store.update((s) => ({
      ...s,
      workflows: { ...s.workflows, [task.id]: { ...s.workflows[task.id]!, held: true } },
    }))
    const radar = createRadar({
      store,
      collectors: [],
      triage: {
        kick: () => undefined,
        retry: () => undefined,
        verdict: () => undefined,
        turnEnded: () => undefined,
        status: () => ({ state: 'idle' as const }),
        dispose: () => undefined,
      } as unknown as Triage,
      now: () => NOW + 5000,
      emit: () => undefined,
      notify: () => undefined,
      morningHour: async () => -1,
      log: () => undefined,
    })
    await radar.linkDash(task.id, 'd1')
    expect(store.value().workflows[task.id]).toMatchObject({
      step: 'build',
      steered: { at: iso(NOW + 5000) },
    })
    expect(store.value().workflows[task.id]?.guessed).toBeUndefined()
    expect(store.value().workflows[task.id]?.held).toBeUndefined()
    radar.dispose()
  })

  it('confirmed by Yes with a Dash task there, moves on but tells no review until the person starts it', async () => {
    // As `radar.workflow` writes Yes: the person's, held.
    const yes = {
      workflow: 'code-change' as const,
      step: 'build' as const,
      steered: { at: iso(NOW - 120_000) },
      held: true as const,
      history: [{ step: 'build' as const, at: iso(NOW - 120_000), by: 'radar' as const }],
    }
    const { flows, store, calls, later } = setup({
      services: [{ label: 'Frontend', running: false, live: false }],
      state: { workflows: { 'github:I1': yes } },
    })
    for (let n = 0; n < 3; n++) {
      await flows.pass([issue])
      later(60_000)
    }
    const w = store.value().workflows['github:I1']!
    expect(w.step).toBe('review')
    expect(calls.filter((c) => c[0] === 'ask' || c[0] === 'start')).toEqual([])
    const view = flows.flows([issue], store.value()).byItem.get('github:I1')
    expect(view).toMatchObject({ ball: 'you', action: { id: 'start-review' } })
  })
})

describe('GitHub, as the workflows read it', () => {
  function github(answer: unknown) {
    const sent: { query: string; variables: Record<string, unknown> }[] = []
    const world = flowWorld({
      run: async () => null,
      git: async () => '',
      token: () => 't',
      fetch: (async (_url: string, init: { body: string }) => {
        sent.push(JSON.parse(init.body) as (typeof sent)[number])
        const next =
          typeof answer === 'function' ? (answer as (n: number) => unknown)(sent.length) : answer
        return { ok: true, status: 200, json: async () => next }
      }) as unknown as typeof fetch,
    })
    return { world, sent }
  }
  const node = (over: Record<string, unknown> = {}) => ({
    number: 7,
    url: 'https://github.com/o/r/pull/7',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    headRefOid: 'abc',
    reviewDecision: null,
    reviewRequests: { totalCount: 0 },
    author: { login: 'me' },
    headRepositoryOwner: { login: 'o' },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    ...over,
  })

  it('counts no fork’s pull request on a branch of the same name, and knows its own', async () => {
    const { world } = github({
      data: {
        viewer: { login: 'me' },
        r0: { pullRequests: { nodes: [node({ headRepositoryOwner: { login: 'fork' } })] } },
        r1: { pullRequests: { nodes: [node()] } },
      },
    })
    const prs = await world.prs([
      { key: 'a', repo: 'o/r', branch: 'main' },
      { key: 'b', repo: 'o/r', branch: 'fix' },
    ])
    expect(prs.has('a')).toBe(false)
    expect(prs.get('b')).toMatchObject({ number: 7, mine: true, headOid: 'abc' })
  })

  it('looks a pull request item up by its own number', async () => {
    const { world, sent } = github({
      data: { viewer: { login: 'me' }, r0: { pullRequest: node({ author: { login: 'al' } }) } },
    })
    const prs = await world.prs([{ key: 'a', repo: 'o/r', number: 7 }])
    expect(prs.get('a')).toMatchObject({ number: 7, mine: false, author: 'al' })
    expect(sent[0]!.query).toContain('pullRequest(number:')
  })

  it('keeps what it could read when one repository is unreadable', async () => {
    const { world } = github({
      data: { viewer: { login: 'me' }, r0: null, r1: { pullRequests: { nodes: [node()] } } },
      errors: [{ message: 'Could not resolve to a Repository' }],
    })
    const prs = await world.prs([
      { key: 'a', repo: 'gone/r', branch: 'x' },
      { key: 'b', repo: 'o/r', branch: 'fix' },
    ])
    expect([...prs.keys()]).toEqual(['b'])
  })

  const merge = (over: Record<string, unknown>, viewer = 'me') =>
    github((n: number) =>
      n === 1
        ? {
            data: {
              viewer: { login: viewer },
              resource: {
                id: 'PR_1',
                repository: { viewerDefaultMergeMethod: 'SQUASH' },
                ...node(over),
              },
            },
          }
        : { data: { mergePullRequest: { pullRequest: { state: 'MERGED' } } } },
    )

  it.each([
    [
      { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING' } } }] } },
      'still running',
    ],
    [
      { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'EXPECTED' } } }] } },
      'still running',
    ],
    [{ reviewDecision: 'CHANGES_REQUESTED' }, 'requested changes'],
    [{ author: { login: 'al' } }, 'not your pull request'],
    [{ headRefOid: 'newer' }, 'New commits'],
    [{ isDraft: true }, 'draft'],
    [{ mergeable: 'CONFLICTING' }, 'conflicts'],
  ])('refuses to merge %o', async (over, error) => {
    const { world, sent } = merge(over)
    await expect(world.merge('https://github.com/o/r/pull/7', 'abc')).rejects.toThrow(error)
    expect(sent).toHaveLength(1)
  })

  it('merges at the commit the person saw', async () => {
    const { world, sent } = merge({})
    await world.merge('https://github.com/o/r/pull/7', 'abc')
    expect(sent[1]!.variables).toEqual({ id: 'PR_1', method: 'SQUASH', oid: 'abc' })
    expect(sent[1]!.query).toContain('expectedHeadOid')
  })
})

describe('the steps drawn', () => {
  it('gives each item its step and folds the pull request into the item it was made for', async () => {
    const { flows, store } = setup({ pr: openPr })
    await flows.pass([issue, prItem])
    const { byItem, folded } = flows.flows([issue, prItem], store.value())
    expect(byItem.get('github:I1')).toMatchObject({
      step: 'merge',
      ball: 'you',
      action: { id: 'merge' },
    })
    expect([...folded]).toEqual(['github:P7'])
  })

  it('offers the preview of the Dash task on a pull request’s branch, and nothing more', async () => {
    const stopped = {
      id: 'dash:d1',
      source: 'dash' as const,
      kind: 'dash-task' as const,
      title: 'Fix the login',
      at: iso(NOW),
      version: 'stopped|',
      dashState: 'stopped' as const,
      branch: 'fix-login',
      repo: 'o/r',
    }
    const { flows, store, calls, world } = setup({
      pr: openPr,
      services: [
        { label: 'Backend', port: 10300, running: false, live: false },
        { label: 'Frontend', port: 7473, running: false, live: false },
      ],
      // The pull request was opened elsewhere: no Dash task of its own.
      state: { dashLinks: {}, signals: { dash: [stopped] } },
    })
    await flows.pass([prItem])
    await flows.pass([prItem])
    expect(store.value().workflows['github:P7']).toMatchObject({ step: 'merge', pr: 7 })
    expect(flows.evidence(prItem, store.value())).toMatchObject({ branchTask: 'd1' })
    expect(flows.evidence(prItem, store.value()).dash).toBeUndefined()
    const view = flows.flows([prItem], store.value()).byItem.get('github:P7')
    expect(view).toMatchObject({
      step: 'merge',
      action: { id: 'merge' },
      place: { kind: 'github' },
      preview: { label: 'Open the preview', running: false, where: 'localhost:7473' },
    })
    // Its task is told nothing and nothing is started by itself.
    expect(calls.filter((c) => c[0] === 'ask' || c[0] === 'start')).toEqual([])
    // Merged, the item closes; the task on its branch is not its to
    // archive, and is named as left open, so closing it can be offered.
    world.pr = { ...openPr, state: 'merged' }
    await flows.pass([prItem])
    await flows.pass([prItem])
    expect(calls.filter((c) => c[0] === 'finish')).toEqual([
      ['finish', 'github:P7', undefined, 'd1'],
    ])
  })

  it('finds no Dash task on a pull request’s branch in another repository', async () => {
    const { flows, store } = setup({
      pr: openPr,
      services: [{ label: 'Frontend', port: 7473, running: false, live: false }],
      state: {
        dashLinks: {},
        signals: {
          dash: [
            {
              id: 'dash:d1',
              source: 'dash',
              kind: 'dash-task',
              title: 'x',
              at: iso(NOW),
              version: 'idle|',
              dashState: 'idle',
              branch: 'fix-login',
              repo: 'o/other',
            },
          ],
        },
      },
    })
    await flows.pass([prItem])
    await flows.pass([prItem])
    expect(flows.evidence(prItem, store.value()).branchTask).toBeUndefined()
    expect(flows.flows([prItem], store.value()).byItem.get('github:P7')?.preview).toBeUndefined()
  })
})

describe('the queue', () => {
  const sig = (id: string, kind: 'issue' | 'pull-request') => ({
    id,
    source: 'github' as const,
    kind,
    title: id,
    at: iso(NOW - 3_600_000),
    version: 'v1',
    repo: 'o/r',
  })
  const ranked = (ball: 'you' | 'agent' | 'world', index: number) => {
    const state: RadarState = {
      ...EMPTY_STATE,
      signals: { github: [sig('github:I1', 'issue'), sig('github:P7', 'pull-request')] },
    }
    const { quiet: _quiet, ...view } = stepView(
      { kind: 'issue' },
      { workflow: 'code-change', step: 'build', history: [] },
      {},
    )!
    const flow = { ...view, ball, index, line: 'the step says' }
    return rank(state, NOW, undefined, {
      byItem: new Map([['github:I1', flow]]),
      folded: new Set(['github:P7']),
    })
  }

  it('waits on a step an agent or the world is at, its reason the step’s', () => {
    for (const ball of ['agent', 'world'] as const) {
      const view = ranked(ball, 1)
      expect(view.waiting.map((i) => [i.id, i.reason])).toEqual([['github:I1', 'the step says']])
      expect(ballCounts(view).onMe).toBe(0)
    }
    expect(ballCounts(ranked('agent', 1)).agents).toBe(1)
  })

  it('makes a later step on the person their work stopped, and leaves the first as it was', () => {
    expect(ranked('you', 2).now.map((i) => [i.id, i.tier, i.reason])).toEqual([
      ['github:I1', 3, 'the step says'],
    ])
    expect(ranked('you', 0).next.map((i) => [i.id, i.tier])).toEqual([['github:I1', 5]])
  })

  it('keeps the item’s own reason when the step’s line says nothing of its own', () => {
    const state: RadarState = {
      ...EMPTY_STATE,
      signals: { github: [{ ...sig('github:I1', 'issue'), detail: 'Asked by Anna' }] },
    }
    const quiet = stepView(
      { kind: 'issue' },
      { workflow: 'code-change', step: 'build', history: [] },
      {},
    )!
    expect(quiet.quiet).toBe(true)
    const view = rank(state, NOW, undefined, {
      byItem: new Map([['github:I1', { ...quiet, index: 2 }]]),
      folded: new Set(),
    })
    expect(viewItems(view).find((i) => i.id === 'github:I1')?.reason).toBe('Asked by Anna')
  })

  it('carries the step on the item and leaves the folded pull request out', () => {
    const items = viewItems(ranked('you', 2))
    expect(items.map((i) => i.id)).toEqual(['github:I1'])
    expect(items[0]!.flow?.line).toBe('the step says')
  })
})

describe('undo of a step', () => {
  it('puts the step back, but keeps what Radar started since marked started', () => {
    const was = { workflow: 'code-change' as const, step: 'build' as const, history: [] }
    const before: RadarState = { ...EMPTY_STATE, workflows: { 'github:I1': was } }
    const print = printOf(before, 'github:I1', { workflow: true })
    const since: RadarState = {
      ...before,
      workflows: { 'github:I1': { ...was, step: 'review', started: { review: iso(NOW) } } },
    }
    expect(restorePrint(since, print).workflows['github:I1']).toEqual({
      ...was,
      started: { review: iso(NOW) },
    })
    // Another change's undo leaves the step alone.
    expect(restorePrint(since, printOf(before, 'github:I1')).workflows).toBe(since.workflows)
  })
})

describe('Radar’s close of merged work', () => {
  function radarOn(start: RadarState) {
    const store = memory(start)
    const lines: DoneLine[] = []
    const radar = createRadar({
      store,
      collectors: [],
      triage: {
        kick: () => undefined,
        retry: () => undefined,
        verdict: () => undefined,
        turnEnded: () => undefined,
        status: () => ({ state: 'idle' as const }),
        dispose: () => undefined,
      } as unknown as Triage,
      now: () => NOW,
      emit: () => undefined,
      notify: () => undefined,
      morningHour: async () => -1,
      logDone: async (l) => void lines.push(...l),
      log: () => undefined,
    })
    return { store, radar, lines }
  }
  const start: RadarState = {
    ...EMPTY_STATE,
    signals: {
      github: [
        {
          id: 'github:I1',
          source: 'github',
          kind: 'issue',
          title: 'Fix the login',
          at: iso(NOW - 60_000),
          version: 'v1',
          url: 'https://github.com/o/r/issues/1',
        },
      ],
    },
    dashLinks: { 'github:I1': { task: 'd1', at: iso(NOW - 30_000) } },
  }

  it('is Radar’s, says so in the record, and its receipt undoes it with the Dash task', async () => {
    const { store, radar, lines } = radarOn(start)
    const item = viewItems((await radar.payload()).view).find((i) => i.id === 'github:I1')!
    const archived: string[] = []
    await radar.finishFlow(item, 'd1', async (t) => void archived.push(t))
    expect(archived).toEqual(['d1'])
    const s = store.value()
    expect(s.closed.at(-1)).toMatchObject({ id: 'github:I1', byRadar: true, reason: 'Merged' })
    expect(s.closed.at(-1)?.byPerson).toBeUndefined()
    expect(s.dashLinks['github:I1']?.closed).toBe(iso(NOW))
    expect(lines.at(-1)).toMatchObject({ event: 'closed', by: 'radar', reason: 'Merged' })
    const receipt = s.actions.at(-1)!
    expect(receipt).toMatchObject({
      by: 'radar',
      verb: 'done',
      undoable: true,
      itemId: 'github:I1',
      file: { kind: 'dash-restore', itemId: 'github:I1', task: 'd1' },
      print: { id: 'github:I1', closed: [] },
    })
    await radar.undo(receipt.id)
    expect(viewItems((await radar.payload()).view).some((i) => i.id === 'github:I1')).toBe(true)
  })

  it('keeps the Dash task left open on the record of the close, archiving nothing', async () => {
    const { store, radar } = radarOn(start)
    const item = viewItems((await radar.payload()).view).find((i) => i.id === 'github:I1')!
    const archived: string[] = []
    await radar.finishFlow(item, undefined, async (t) => void archived.push(t), 'd9')
    expect(archived).toEqual([])
    expect(store.value().closed.at(-1)).toMatchObject({
      id: 'github:I1',
      byRadar: true,
      reason: 'Merged',
      task: 'd9',
    })
  })

  it('closes nothing when Dash refuses the archive', async () => {
    const { store, radar } = radarOn(start)
    const item = viewItems((await radar.payload()).view).find((i) => i.id === 'github:I1')!
    await expect(
      radar.finishFlow(item, 'd1', async () => {
        throw new Error('Dash refused')
      }),
    ).rejects.toThrow('Dash refused')
    const s = store.value()
    expect(s.closed).toEqual([])
    expect(s.actions).toEqual([])
    expect(s.dashLinks['github:I1']?.closed).toBeUndefined()
  })
})

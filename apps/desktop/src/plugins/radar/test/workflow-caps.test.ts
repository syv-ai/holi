/**
 * The workflow capabilities (docs/features/radar.md, Workflows): the
 * person's hand on a step, kept as a receipt that undoes it; the step's
 * action on their click, marked before Dash is told and never by itself;
 * and where a step happens, the preview started on the way.
 */
import { describe, expect, it } from 'vitest'
import { radarCapabilities, type RadarCapabilityDeps } from '../main/capabilities'
import type { PortHolder } from '../main/ports'
import type { RadarPayload } from '../main/radar'
import { flowWorld } from '../main/workflows'
import type { Item } from '../shared/rank'
import { stepView, type Evidence, type StepId, type WorkflowState } from '../shared/workflow'

const NOW = Date.parse('2026-12-08T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

const at = (step: StepId, over: Partial<WorkflowState> = {}): WorkflowState => ({
  workflow: 'code-change',
  step,
  history: [{ step, at: iso(NOW - 60_000), by: 'radar' }],
  ...over,
})

/** This machine's ports, none held by anything else. */
const free: RadarCapabilityDeps['ports'] = {
  holder: async () => null,
  answers: async () => false,
}

function setup(
  state: WorkflowState | undefined,
  evidence: Evidence,
  over: Partial<Item> = {},
  others: Record<string, WorkflowState> = {},
  flows: Partial<RadarCapabilityDeps['flows']> = {},
  ports: RadarCapabilityDeps['ports'] = free,
) {
  const calls: unknown[][] = []
  // What the default Dash runs: a started service runs and answers.
  const runs = new Set<string>()
  let stored = state
  const item = (): Item => {
    const base: Item = {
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
      at: iso(NOW),
      ...over,
    }
    const flow = stored === undefined ? null : stepView(base, stored, evidence)
    return flow === null ? base : { ...base, flow }
  }
  const payload = () =>
    ({
      view: {
        now: [item()],
        next: [],
        waiting: [],
        agentAsks: [],
        followUps: [],
        later: [],
        blocked: [],
      },
    }) as unknown as RadarPayload
  const caps = radarCapabilities({
    now: () => NOW,
    radar: {
      payload: async () => payload(),
      workflowOf: async () => ({ state: stored, evidence }),
      setWorkflow: async (
        id: string,
        change: (
          w: WorkflowState | undefined,
          all: Record<string, WorkflowState>,
        ) => WorkflowState | null,
      ) => {
        // As the store does: a change that throws writes nothing.
        stored =
          change(stored, { ...others, ...(stored === undefined ? {} : { [id]: stored }) }) ??
          undefined
        calls.push(['set', stored?.step, stored?.started])
        return payload()
      },
      print: async (id: string, keep?: { workflow?: boolean }) => ({
        id,
        closed: [],
        ...(keep?.workflow === true ? { workflow: stored ?? null } : {}),
      }),
      record: async (action: unknown) => void calls.push(['receipt', action]),
      flowPass: async () => undefined,
      sweep: async () => undefined,
    },
    flows: {
      ask: async (task: string, text: string) => {
        calls.push(['ask', task, text.split('\n')[0], stored?.started])
      },
      merge: async (url: string, oid: string) => void calls.push(['merge', url, oid]),
      services: async () => [
        {
          label: 'Frontend',
          port: 7473,
          running: runs.has('Frontend'),
          live: runs.has('Frontend'),
        },
      ],
      startService: async (task: string, label: string) => {
        calls.push(['start', task, label])
        runs.add(label)
      },
      serviceOutput: async () => '',
      taskPath: async () => '/worktrees/d1',
      ...flows,
    },
    ports,
    sleep: async () => undefined,
    openLink: async (url: string) => void calls.push(['open', url]),
  } as unknown as RadarCapabilityDeps)
  const run = (name: 'radar.step' | 'radar.workflow' | 'radar.act' | 'radar.where', raw: unknown) =>
    (caps[name].run as (ctx: never, p: never) => Promise<unknown>)(
      {} as never,
      caps[name].params(raw) as never,
    )
  return { run, calls, stored: () => stored, caps }
}

const dash = { task: 'd1', state: 'idle', sent: true } as const
const pr: NonNullable<Evidence['pr']> = {
  url: 'https://github.com/o/r/pull/7',
  number: 7,
  state: 'open',
  checks: 'passing',
  mine: true,
  headOid: 'abc123',
}
const merging = at('merge', { pr: 7 })

describe('radar.step', () => {
  it('steers, and keeps a receipt whose undo puts the step back', async () => {
    const { run, calls, stored } = setup(at('test'), { dash })
    await run('radar.step', { id: 'github:I1', to: 'back', by: 'you' })
    expect(stored()).toMatchObject({ step: 'review', steered: { at: iso(NOW) } })
    const receipt = calls.find((c) => c[0] === 'receipt')![1]
    expect(receipt).toMatchObject({
      verb: 'step',
      undoable: true,
      print: { workflow: { step: 'test' } },
    })
  })

  it('marks the preview tested only at Test, and goes no further than Pull request', async () => {
    const { run, stored } = setup(at('test'), {
      dash,
      services: [{ label: 'Frontend', running: true, live: true }],
      // An open pull request already: the pass moves it on, not the click.
      pr: { ...pr, state: 'merged' },
    })
    await run('radar.step', { id: 'github:I1', tested: true })
    expect(stored()?.step).toBe('pr')
    expect(stored()?.started).toBeUndefined()
    const early = setup(at('review'), { dash })
    await expect(early.run('radar.step', { id: 'github:I1', tested: true })).rejects.toThrow(
      'not Test',
    )
  })

  it('refuses an item that follows no workflow', async () => {
    const { run } = setup(undefined, {}, { source: 'mail', kind: 'message' })
    await expect(run('radar.step', { id: 'github:I1', to: 'next' })).rejects.toThrow('no workflow')
  })

  it('takes a step by name, next or back, nothing else', () => {
    const { run } = setup(at('test'), {})
    expect(() => run('radar.step', { id: 'github:I1', to: 'later' })).toThrow('to is one of')
  })
})

describe('radar.workflow', () => {
  it('switches, undoably, and refuses the one it has', async () => {
    const { run, calls, stored } = setup(at('review'), { dash })
    await run('radar.workflow', { id: 'github:I1', workflow: 'plain', by: 'you' })
    expect(stored()?.workflow).toBe('plain')
    expect(calls.find((c) => c[0] === 'receipt')![1]).toMatchObject({
      verb: 'workflow',
      undoable: true,
    })
    await expect(run('radar.workflow', { id: 'github:I1', workflow: 'plain' })).rejects.toThrow(
      'already',
    )
  })
})

describe('radar.act', () => {
  it('asks the Dash task to open the PR, marked first, and only once', async () => {
    const { run, calls } = setup(at('pr'), { dash })
    await run('radar.act', { id: 'github:I1', by: 'you' })
    expect(calls.find((c) => c[0] === 'ask')).toEqual([
      'ask',
      'd1',
      'The person asked, from Radar, to open the pull request for this work now.',
      { pr: iso(NOW) },
    ])
    expect(calls.find((c) => c[0] === 'receipt')![1]).toMatchObject({
      verb: 'act',
      undoable: false,
    })
    // Asked already: the step offers it no more.
    await expect(run('radar.act', { id: 'github:I1', action: 'open-pr' })).rejects.toThrow(
      'does not offer open-pr',
    )
  })

  it('merges on the click at the commit it was read at', async () => {
    const { run, calls } = setup(merging, { pr })
    expect(await run('radar.act', { id: 'github:I1', action: 'merge', step: 'merge' })).toEqual({
      ok: true,
    })
    expect(calls).toContainEqual(['merge', pr.url, 'abc123'])
  })

  it.each([
    [{ checks: 'failing' }, 'does not offer merge'],
    [{ checks: 'pending' }, 'does not offer merge'],
    [{ changesRequested: true }, 'does not offer merge'],
    [{ conflicting: true }, 'does not offer merge'],
    [{ draft: true }, 'does not offer merge'],
    [{ mine: false, author: 'alice' }, 'does not offer merge'],
  ] as const)('refuses to merge a pull request %o', async (over, error) => {
    const { run, calls } = setup(merging, { pr: { ...pr, ...over } })
    await expect(run('radar.act', { id: 'github:I1', action: 'merge' })).rejects.toThrow(error)
    expect(calls.some((c) => c[0] === 'merge')).toBe(false)
  })

  it('refuses to merge a review asked of me, even asked for by name', async () => {
    const { run, calls } = setup(
      merging,
      { pr: { ...pr, mine: false } },
      { kind: 'review', url: pr.url },
    )
    await expect(run('radar.act', { id: 'github:I1', action: 'merge' })).rejects.toThrow()
    expect(calls.some((c) => c[0] === 'merge')).toBe(false)
  })

  it('opens the pull request to ask for a review, once, in main', async () => {
    const { run, calls } = setup(merging, { pr: { ...pr, draft: true } })
    expect(await run('radar.act', { id: 'github:I1', action: 'request-review' })).toEqual({
      ok: true,
      opened: pr.url,
    })
    expect(calls.filter((c) => c[0] === 'open')).toEqual([['open', pr.url]])
  })

  it('refuses a click meant for a step it has left', async () => {
    const { run, calls } = setup(at('pr'), { dash })
    await expect(
      run('radar.act', { id: 'github:I1', action: 'open-pr', step: 'test' }),
    ).rejects.toThrow('not test')
    expect(calls.some((c) => c[0] === 'ask')).toBe(false)
  })

  it('sends one turn for a double click', async () => {
    const { run, calls } = setup(at('pr'), { dash })
    const both = await Promise.allSettled([
      run('radar.act', { id: 'github:I1', action: 'open-pr' }),
      run('radar.act', { id: 'github:I1', action: 'open-pr' }),
    ])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(calls.filter((c) => c[0] === 'ask')).toHaveLength(1)
  })

  it('never tells one Dash task to open the pull request for two items', async () => {
    const other = at('pr', { task: 'd1', started: { pr: iso(NOW - 1) } })
    const { run, calls } = setup(at('pr'), { dash }, {}, { 'github:I2': other })
    await expect(run('radar.act', { id: 'github:I1', action: 'open-pr' })).rejects.toThrow(
      'already',
    )
    expect(calls.some((c) => c[0] === 'ask')).toBe(false)
  })

  it('starts the review of a session the person ran by hand only on their click, once', async () => {
    const { run, calls, stored } = setup(at('review'), {
      dash: { task: 'd1', state: 'idle', changes: true },
    })
    await run('radar.act', { id: 'github:I1', action: 'start-review', step: 'review' })
    expect(stored()?.started?.review).toBe(iso(NOW))
    expect(calls.filter((c) => c[0] === 'ask')).toHaveLength(1)
    await expect(run('radar.act', { id: 'github:I1', action: 'start-review' })).rejects.toThrow()
    expect(calls.filter((c) => c[0] === 'ask')).toHaveLength(1)
  })

  it('refuses an action of another step', async () => {
    const { run } = setup(at('review', { started: { review: iso(NOW) } }), { dash })
    await expect(run('radar.act', { id: 'github:I1', action: 'merge' })).rejects.toThrow(
      'not for this step',
    )
  })

  it('reviews again under a new verdict', async () => {
    const before = at('review', {
      started: { review: iso(NOW - 99_000) },
      note: { step: 'review', text: 'fails', at: iso(NOW - 1), ok: false },
    })
    const { run, calls, stored } = setup(before, { dash })
    await run('radar.act', { id: 'github:I1' })
    expect(stored()).toMatchObject({ started: { review: iso(NOW) } })
    expect(stored()?.note).toBeUndefined()
    expect(calls.find((c) => c[0] === 'ask')?.[2]).toMatch(/^Review the work/)
  })
})

describe('radar.where', () => {
  it('is a writing capability: it may start a service', () => {
    expect(setup(at('test'), { dash }).caps['radar.where'].writes).toBe(true)
  })

  it('starts the preview on the way and gives its address', async () => {
    const { run, calls } = setup(at('test'), {
      dash,
      services: [{ label: 'Frontend', running: false, live: false }],
    })
    expect(await run('radar.where', { id: 'github:I1' })).toEqual({
      kind: 'url',
      url: 'http://localhost:7473',
    })
    expect(calls).toContainEqual(['start', 'd1', 'Frontend'])
  })

  it('names the Dash task, the pull request, or where the item lives', async () => {
    expect(await setup(at('review'), { dash }).run('radar.where', { id: 'github:I1' })).toEqual({
      kind: 'dash',
      task: 'd1',
    })
    expect(await setup(at('merge'), { pr }).run('radar.where', { id: 'github:I1' })).toEqual({
      kind: 'url',
      url: pr.url,
    })
    expect(await setup(undefined, {}).run('radar.where', { id: 'github:I1' })).toEqual({
      kind: 'source',
    })
  })
})

describe('radar.where with preview', () => {
  /** Dash as `dashctl` answers: the services of `.dash/ports.json`, a
   *  start that says ok (or ok: false with the reason) after which the
   *  service runs, answering from the `upAfter`th list on (or exiting at
   *  once, or never answering), and what a service's tab shows. */
  function fakeDash(
    o: {
      /** Running in Dash, and answering, already. */
      backend?: boolean
      frontend?: boolean
      refuse?: string
      /** What starting each does, when not run and answer. */
      start?: Partial<Record<'Backend' | 'Frontend', 'exits' | 'silent'>>
      /** The list reads after a start before its port answers. */
      upAfter?: number
      output?: Partial<Record<'Backend' | 'Frontend', string>>
    } = {},
  ): { world: RadarCapabilityDeps['flows']; started: string[][]; lists: () => number } {
    const started: string[][] = []
    let lists = 0
    /** Each started service: the list read it was started at. */
    const since = new Map<string, number>()
    const state = (label: 'Backend' | 'Frontend', already: boolean | undefined) => {
      if (already === true) return { running: true, liveness: 'up' }
      const at = since.get(label)
      if (at === undefined || o.start?.[label] === 'exits')
        return { running: false, liveness: 'down' }
      const up = o.start?.[label] !== 'silent' && lists - at >= (o.upAfter ?? 0)
      return { running: true, liveness: up ? 'up' : 'down' }
    }
    const world = flowWorld({
      run: async (args) => {
        if (args[0] === 'services' && args[1] === 'list') {
          lists++
          return JSON.stringify([
            {
              label: 'Backend',
              hostPort: 10300,
              url: 'http://localhost:10300',
              ...state('Backend', o.backend),
              hasRunCommand: true,
            },
            {
              label: 'Frontend',
              hostPort: 7473,
              url: 'http://localhost:7473',
              ...state('Frontend', o.frontend),
              hasRunCommand: true,
            },
            // Up, but Dash does not run it: no run command, never started.
            {
              label: 'Postgres',
              hostPort: 5432,
              url: 'http://localhost:5432',
              liveness: 'up',
              hasRunCommand: false,
              running: false,
            },
          ])
        }
        if (args[0] === 'services' && args[1] === 'start') {
          started.push([...args])
          if (o.refuse !== undefined) return JSON.stringify({ ok: false, reason: o.refuse })
          since.set(args.at(-1)!, lists)
          return JSON.stringify({ ok: true })
        }
        if (args[0] === 'services' && args[1] === 'output') {
          const out = o.output?.[args[2] as 'Backend' | 'Frontend']
          if (out === undefined) throw new Error(`${args[2]} is not running in Dash`)
          return out
        }
        if (args[0] === 'tasks' && args[1] === 'get') {
          return JSON.stringify({
            id: args[2],
            path: `/Users/me/flows/.claude/worktrees/${args[2]}`,
          })
        }
        throw new Error(`unexpected dashctl ${args.join(' ')}`)
      },
      git: async () => '',
      token: () => null,
      fetch: (() => {
        throw new Error('no GitHub here')
      }) as unknown as typeof fetch,
    })
    return { world, started, lists: () => lists }
  }

  /** A pull request of mine at Merge, with a Dash task found on its branch. */
  const onBranch: Evidence = {
    pr,
    branchTask: 'd9',
    services: [
      { label: 'Backend', port: 10300, running: false, live: false },
      { label: 'Frontend', port: 7473, running: false, live: false },
    ],
  }
  const prOver: Partial<Item> = { kind: 'pull-request', url: pr.url }

  it('starts the backend, then the frontend, once, never Postgres, and gives the address once both answer', async () => {
    const dash = fakeDash({ upAfter: 3 })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world)
    expect(await run('radar.where', { id: 'github:I1', preview: true })).toEqual({
      kind: 'url',
      url: 'http://localhost:7473',
    })
    expect(dash.started).toEqual([
      ['services', 'start', '--task-id', 'd9', '--label', 'Backend'],
      ['services', 'start', '--task-id', 'd9', '--label', 'Frontend'],
    ])
    // The list before, then looks until both answered on the third.
    expect(dash.lists()).toBe(4)
  })

  it('starts nothing that runs already, and gives the address at once', async () => {
    const dash = fakeDash({ backend: true, frontend: true })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world)
    expect(await run('radar.where', { id: 'github:I1', preview: true })).toEqual({
      kind: 'url',
      url: 'http://localhost:7473',
    })
    expect(dash.started).toEqual([])
    expect(dash.lists()).toBe(1)
    const half = fakeDash({ frontend: true })
    await setup(merging, onBranch, prOver, {}, half.world).run('radar.where', {
      id: 'github:I1',
      preview: true,
    })
    expect(half.started).toEqual([['services', 'start', '--task-id', 'd9', '--label', 'Backend']])
  })

  it('uses the item’s own Dash task at Pull request', async () => {
    const own = fakeDash({ backend: true })
    const ev: Evidence = {
      dash: { task: 'd1', state: 'idle', sent: true },
      services: [{ label: 'Frontend', port: 7473, running: false, live: false }],
    }
    await setup(at('pr'), ev, {}, {}, own.world).run('radar.where', {
      id: 'github:I1',
      preview: true,
    })
    expect(own.started).toEqual([['services', 'start', '--task-id', 'd1', '--label', 'Frontend']])
  })

  it('starts it once for a double click', async () => {
    const dash = fakeDash()
    const { run } = setup(merging, onBranch, prOver, {}, dash.world)
    const both = await Promise.allSettled([
      run('radar.where', { id: 'github:I1', preview: true }),
      run('radar.where', { id: 'github:I1', preview: true }),
    ])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(dash.started).toHaveLength(2)
  })

  it('says why when Dash could not start it', async () => {
    const dash = fakeDash({ refuse: 'the port is taken' })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world)
    await expect(run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow(
      'the port is taken',
    )
  })

  /** Ports another worktree's dev servers hold, left running for weeks. */
  const other = '/Users/me/flows/.claude/worktrees/date-picker-input-87f'
  const held = (holders: Record<number, PortHolder>): RadarCapabilityDeps['ports'] => ({
    holder: async (port) => holders[port] ?? null,
    answers: async (port) => holders[port] !== undefined,
  })

  it('starts nothing on a port somebody else holds, and says which and who', async () => {
    const dash = fakeDash()
    const ports = held({ 10300: { pid: 49443, command: 'python3.1', cwd: other } })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world, ports)
    const refused = run('radar.where', { id: 'github:I1', preview: true })
    await expect(refused).rejects.toThrow(
      [
        'Port 10300 (Backend) is already in use by something Dash did not start.',
        'Held by python3.1 in …/.claude/worktrees/date-picker-input-87f (pid 49443).',
        'Stop it, then open the preview again.',
      ].join('\n'),
    )
    expect(dash.started).toEqual([])
  })

  it('names every port taken, with no holder when it cannot be read', async () => {
    const dash = fakeDash()
    // Nothing found listening, but both ports answer.
    const ports = { holder: async () => null, answers: async () => true }
    const { run } = setup(merging, onBranch, prOver, {}, dash.world, ports)
    await expect(run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow(
      [
        'Ports 10300 (Backend) and 7473 (Frontend) are already in use by something Dash did not start.',
        'Stop it, then open the preview again.',
      ].join('\n'),
    )
    expect(dash.started).toEqual([])
  })

  it('refuses a frontend Dash runs whose port another worktree holds', async () => {
    // Dash's Vite moved itself to another port; the old one answers on 7473.
    const dash = fakeDash({ backend: true, frontend: true })
    const ports = held({ 7473: { pid: 49500, command: 'node', cwd: `${other}/frontend` } })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world, ports)
    await expect(run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow(
      [
        'Port 7473 (Frontend) is already in use by something Dash did not start.',
        'Held by node in …/worktrees/date-picker-input-87f/frontend (pid 49500).',
        'Stop it, restart Frontend in Dash, then open the preview again.',
      ].join('\n'),
    )
    expect(dash.started).toEqual([])
  })

  it('takes a listener in the task’s own worktree for the service Dash runs', async () => {
    const dash = fakeDash({ backend: true, frontend: true })
    const ports = held({
      7473: { pid: 2, command: 'node', cwd: '/Users/me/flows/.claude/worktrees/d9/frontend' },
    })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world, ports)
    expect(await run('radar.where', { id: 'github:I1', preview: true })).toEqual({
      kind: 'url',
      url: 'http://localhost:7473',
    })
  })

  it('refuses when the backend stops after it is started, with its last lines', async () => {
    const dash = fakeDash({
      start: { Backend: 'exits' },
      output: { Backend: 'INFO: Started\nERROR: [Errno 48] Address already in use' },
    })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world)
    await expect(run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow(
      [
        'Backend did not start.',
        'Dash started it, but it stopped. Its last lines:',
        'INFO: Started',
        'ERROR: [Errno 48] Address already in use',
      ].join('\n'),
    )
  })

  it('says where to look when a stopped backend’s lines cannot be read', async () => {
    const dash = fakeDash({ start: { Backend: 'exits' } })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world)
    await expect(run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow(
      'Backend did not start.\nDash started it, but it stopped: its tab in Dash says why.',
    )
  })

  it('refuses a frontend that never answers, after a bounded wait', async () => {
    const dash = fakeDash({
      start: { Frontend: 'silent' },
      output: { Frontend: 'Port 7473 is in use, trying another one...' },
    })
    const { run } = setup(merging, onBranch, prOver, {}, dash.world)
    await expect(run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow(
      [
        'Frontend did not start.',
        'Nothing answered on port 7473 within 20 seconds. Its last lines:',
        'Port 7473 is in use, trying another one...',
      ].join('\n'),
    )
    // 20 seconds of looks, half a second apart, and no more.
    expect(dash.lists()).toBe(42)
  })

  it('opens nothing at Test when the preview cannot start', async () => {
    const ports = held({ 7473: { pid: 49500, command: 'node', cwd: `${other}/frontend` } })
    const testing = setup(
      at('test'),
      { dash, services: [{ label: 'Frontend', port: 7473, running: false, live: true }] },
      {},
      {},
      {},
      ports,
    )
    await expect(testing.run('radar.where', { id: 'github:I1' })).rejects.toThrow(
      'Port 7473 (Frontend) is already in use',
    )
    expect(testing.calls.filter((c) => c[0] === 'start' || c[0] === 'open')).toEqual([])
  })

  it('refuses a step that offers no preview, and starts nothing', async () => {
    const dash = fakeDash()
    const none = setup(merging, { pr }, prOver, {}, dash.world)
    await expect(none.run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow(
      'offers no preview',
    )
    const testing = setup(at('test'), onBranch, prOver, {}, dash.world)
    await expect(testing.run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow(
      'offers no preview',
    )
    expect(dash.started).toEqual([])
  })

  it('refuses a frontend with no port before starting anything', async () => {
    const started: string[] = []
    const { run } = setup(
      merging,
      onBranch,
      prOver,
      {},
      {
        services: async () => [
          { label: 'Backend', running: false, live: false },
          { label: 'Frontend', running: false, live: false },
        ],
        startService: async (_task: string, label: string) => void started.push(label),
      },
    )
    await expect(run('radar.where', { id: 'github:I1', preview: true })).rejects.toThrow('no port')
    expect(started).toEqual([])
  })
})

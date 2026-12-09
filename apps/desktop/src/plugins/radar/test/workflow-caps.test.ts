/**
 * The workflow capabilities (docs/features/radar.md, Workflows): the
 * person's hand on a step, kept as a receipt that undoes it; the step's
 * action on their click, marked before Dash is told and never by itself;
 * and where a step happens, the preview started on the way.
 */
import { describe, expect, it } from 'vitest'
import { radarCapabilities, type RadarCapabilityDeps } from '../main/capabilities'
import type { RadarPayload } from '../main/radar'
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

function setup(
  state: WorkflowState | undefined,
  evidence: Evidence,
  over: Partial<Item> = {},
  others: Record<string, WorkflowState> = {},
) {
  const calls: unknown[][] = []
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
      services: async () => [{ label: 'Frontend', port: 7473, running: false }],
      startService: async (task: string, label: string) => void calls.push(['start', task, label]),
    },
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
      services: [{ label: 'Frontend', running: true }],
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
      services: [{ label: 'Frontend', running: false }],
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

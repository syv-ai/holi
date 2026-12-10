/**
 * Radar's workflows (docs/features/radar.md, Workflows): each evidence rule
 * of the code-change workflow, the person's steering and what it holds,
 * forward only, and every internal step started once.
 */
import { describe, expect, it } from 'vitest'
import {
  advance,
  backendsOf,
  branchTaskOf,
  flowStateOf,
  initial,
  markTested,
  readVerdict,
  REVIEW_SILENT_MS,
  reviewBrief,
  reviewNonce,
  steer,
  stepView,
  switchWorkflow,
  workflowFor,
  type Evidence,
  type StepId,
  type WorkflowState,
} from '../shared/workflow'

const NOW = Date.parse('2026-12-08T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

const at = (step: StepId, over: Partial<WorkflowState> = {}): WorkflowState => ({
  workflow: 'code-change',
  step,
  history: [{ step, at: iso(NOW - 60_000), by: 'radar' }],
  ...over,
})

const pr = (over: Partial<NonNullable<Evidence['pr']>> = {}): NonNullable<Evidence['pr']> => ({
  url: 'https://github.com/o/r/pull/7',
  number: 7,
  state: 'open',
  ...over,
})

const frontend = {
  label: 'Frontend',
  port: 7473,
  url: 'http://localhost:7473',
  running: false,
  live: false,
}

describe('workflowFor', () => {
  it.each([
    [{ source: 'github', kind: 'issue' }, 'code-change'],
    [{ source: 'github', kind: 'pull-request' }, 'code-change'],
    [{ source: 'github', kind: 'review' }, 'code-change'],
    [{ source: 'sessions', kind: 'branch' }, 'code-change'],
    [{ source: 'dash', kind: 'dash-task', branch: 'fix-login' }, 'code-change'],
    [{ source: 'dash', kind: 'dash-task', branch: 'main' }, 'plain'],
    [{ source: 'dash', kind: 'dash-task' }, 'plain'],
    [{ source: 'chats', kind: 'conversation', repo: 'o/r' }, 'code-change'],
    [{ source: 'chats', kind: 'conversation' }, 'plain'],
    [{ source: 'mail', kind: 'message' }, 'plain'],
  ] as const)('%o follows %s', (item, workflow) => {
    expect(workflowFor(item)).toBe(workflow)
  })
})

describe('flowStateOf', () => {
  it('drops a default placement the item no longer follows, never the person’s choice', () => {
    const onMain = { source: 'dash', kind: 'dash-task', branch: 'main' } as const
    expect(flowStateOf(onMain, at('review'))).toBeUndefined()
    const chosen = at('review', { steered: { at: iso(NOW) } })
    expect(flowStateOf(onMain, chosen)).toBe(chosen)
  })
})

describe('initial', () => {
  it('starts at Build, or at Merge when an open pull request stands for it already', () => {
    expect(initial('code-change', {}, NOW).step).toBe('build')
    expect(initial('code-change', { pr: pr() }, NOW)).toMatchObject({ step: 'merge', pr: 7 })
  })

  it('takes an old merged or closed pull request on the branch for no evidence', () => {
    for (const state of ['merged', 'closed'] as const) {
      const w = initial('code-change', { pr: pr({ state }) }, NOW)
      expect(w.step).toBe('build')
      expect(w.pr).toBeUndefined()
    }
  })

  it('puts a pull request or a review asked of me at Merge, read or not', () => {
    expect(initial('code-change', {}, NOW, 'review').step).toBe('merge')
    expect(initial('code-change', {}, NOW, 'pull-request').step).toBe('merge')
  })
})

describe('Build', () => {
  it('is done when its Dash task, started for it, is idle with work in it', () => {
    const r = advance(
      at('build'),
      { dash: { task: 'd1', state: 'idle', worked: true, changes: true } },
      NOW,
    )
    expect(r.state.step).toBe('review')
    expect(r.state.history.at(-1)).toEqual({ step: 'review', at: iso(NOW), by: 'radar' })
  })

  it('is done when an open pull request exists, and not for an old one', () => {
    expect(advance(at('build'), { pr: pr() }, NOW).state.step).toBe('review')
    expect(advance(at('build'), { pr: pr({ state: 'merged' }) }, NOW).changed).toBe(false)
    expect(advance(at('build'), { pr: pr({ state: 'closed' }) }, NOW).changed).toBe(false)
  })

  it('ignores the pull request when the person put it back on Build', () => {
    const back = steer(at('review'), 'build', NOW)
    expect(advance(back, { pr: pr() }, NOW).changed).toBe(false)
  })

  it('waits while the task is idle from before, or has no changes', () => {
    expect(advance(at('build'), { dash: { task: 'd1', state: 'idle' } }, NOW).changed).toBe(false)
    const none = advance(
      at('build'),
      { dash: { task: 'd1', state: 'idle', worked: true, changes: false } },
      NOW,
    )
    expect(none.state.step).toBe('build')
  })

  it('counts a turn it saw at work: idle afterwards is done', () => {
    const seen = advance(at('build'), { dash: { task: 'd1', state: 'working' } }, NOW)
    expect(seen.state).toMatchObject({ step: 'build', worked: iso(NOW) })
    expect(advance(seen.state, { dash: { task: 'd1', state: 'stopped' } }, NOW).state.step).toBe(
      'review',
    )
  })

  it.each([
    [undefined, 'you', 'Not started: Send starts it in Dash', null],
    ['working', 'agent', 'An agent is building it in Dash', 'dash'],
    ['waiting', 'you', 'Its Dash task waits for your permission', 'dash'],
    ['error', 'you', 'Its Dash task stopped on an error', 'dash'],
    ['needs-trust', 'you', 'Its Dash task needs you to trust the folder', 'dash'],
  ] as const)('with its task %s, the ball is on %s', (state, ball, line, place) => {
    const ev: Evidence = state === undefined ? {} : { dash: { task: 'd1', state } }
    const view = stepView({ kind: 'issue' }, at('build'), ev)!
    expect(view).toMatchObject({ step: 'build', index: 0, total: 6, ball, line })
    expect(view.place?.kind ?? null).toBe(place)
  })
})

describe('Review', () => {
  // Sent through Radar, at rest, with work in its worktree.
  const dash = { task: 'd1', state: 'idle', sent: true, changes: true } as const

  it('starts the review once, then the preview once, when the task has one', () => {
    const first = advance(at('review'), { dash, services: [frontend] }, NOW)
    expect(first).toMatchObject({ start: 'review', changed: true })
    expect(first.state.started?.review).toBe(iso(NOW))
    const second = advance(first.state, { dash, services: [frontend] }, NOW)
    expect(second.start).toBe('preview')
    const third = advance(second.state, { dash, services: [frontend] }, NOW)
    expect(third).toMatchObject({ changed: false })
    expect(third.start).toBeUndefined()
  })

  it('starts no preview for a task without services', () => {
    const first = advance(at('review'), { dash, services: [] }, NOW)
    expect(advance(first.state, { dash, services: [] }, NOW).start).toBeUndefined()
  })

  it('starts nothing with no Dash task, or one that asks the person', () => {
    expect(advance(at('review'), {}, NOW).start).toBeUndefined()
    expect(
      advance(at('review'), { dash: { ...dash, state: 'waiting' } }, NOW).start,
    ).toBeUndefined()
  })

  it('never starts while its task is at work', () => {
    for (const state of ['working', 'starting'] as const) {
      const r = advance(at('review'), { dash: { ...dash, state } }, NOW)
      expect(r.changed).toBe(false)
      expect(stepView({ kind: 'issue' }, at('review'), { dash: { ...dash, state } })!.ball).toBe(
        'agent',
      )
    }
  })

  it('never takes over a session the person runs by hand, nor work it cannot see', () => {
    for (const d of [
      { ...dash, sent: false },
      { task: 'd1', state: 'idle', sent: true },
      { ...dash, changes: false },
    ] as const) {
      expect(advance(at('review'), { dash: d }, NOW).changed).toBe(false)
      expect(stepView({ kind: 'issue' }, at('review'), { dash: d })).toMatchObject({
        ball: 'you',
        action: { id: 'start-review', label: 'Start the review' },
        place: { kind: 'dash' },
      })
    }
  })

  it('reads no verdict while the task is still at its turn', () => {
    const started = at('review', { started: { review: iso(NOW - 1000) } })
    const ev = {
      dash: { ...dash, state: 'working' as const },
      review: { ok: true, text: 'clean', at: iso(NOW) },
    }
    expect(advance(started, ev, NOW).changed).toBe(false)
  })

  it('is not silent while its task waits for a permission', () => {
    const started = at('review', { started: { review: iso(NOW) } })
    const waiting = { dash: { ...dash, state: 'waiting' as const } }
    expect(advance(started, waiting, NOW + REVIEW_SILENT_MS).changed).toBe(false)
    expect(stepView({ kind: 'issue' }, started, waiting)).toMatchObject({
      ball: 'you',
      line: 'Its Dash task waits for your permission',
      place: { kind: 'dash' },
    })
  })

  it('says it could not read the review when the terminal is gone, and takes a late verdict', () => {
    const started = at('review', { started: { review: iso(NOW) } })
    const unread = advance(started, { dash, unread: 'session not found' }, NOW + REVIEW_SILENT_MS)
    expect(unread.state.note?.text).toMatch(/could not read the review/)
    const late = advance(
      unread.state,
      { dash, review: { ok: true, text: 'clean', at: iso(NOW) } },
      NOW + REVIEW_SILENT_MS + 1,
    )
    expect(late.state.step).toBe('test')
  })

  it('moves to Test on a passing verdict', () => {
    const started = at('review', { started: { review: iso(NOW - 1000) } })
    const r = advance(started, { dash, review: { ok: true, text: 'clean', at: iso(NOW) } }, NOW)
    expect(r.state.step).toBe('test')
  })

  it('comes back to the person with the findings on a failing one', () => {
    const started = at('review', { started: { review: iso(NOW - 1000) } })
    const r = advance(
      started,
      { dash, review: { ok: false, text: 'two tests fail', at: iso(NOW) } },
      NOW,
    )
    expect(r.state).toMatchObject({
      step: 'review',
      note: { step: 'review', text: 'two tests fail', ok: false },
    })
    const view = stepView({ kind: 'issue' }, r.state, { dash })!
    expect(view).toMatchObject({
      ball: 'you',
      line: 'Review: two tests fail',
      action: { id: 'review-again' },
    })
  })

  it('stays on the agent while it has not reported, and comes back after a long silence', () => {
    const started = at('review', { started: { review: iso(NOW) } })
    expect(stepView({ kind: 'issue' }, started, { dash })!.ball).toBe('agent')
    expect(advance(started, { dash }, NOW + REVIEW_SILENT_MS - 1).changed).toBe(false)
    // Still at work: no silence however long.
    expect(
      advance(started, { dash: { ...dash, state: 'working' } }, NOW + REVIEW_SILENT_MS).changed,
    ).toBe(false)
    const silent = advance(started, { dash }, NOW + REVIEW_SILENT_MS)
    expect(silent.state.note?.text).toMatch(/no verdict/)
    expect(stepView({ kind: 'issue' }, silent.state, { dash })!.ball).toBe('you')
  })
})

describe('the review verdict', () => {
  const nonce = 'a1b2c3'

  it('is read from the last marker with its nonce, past what surrounds it', () => {
    const text = [
      'some work',
      `⏺ ${'RADAR-REVIEW'} ${nonce}: fail — old`,
      'more work',
      `  **RADAR-REVIEW ${nonce}: pass** — Two fixes, all tests green`,
      '───',
    ].join('\n')
    expect(readVerdict(text, nonce)).toEqual({ ok: true, text: 'Two fixes, all tests green' })
  })

  it('never takes the brief itself, nor another review’s verdict', () => {
    expect(readVerdict(reviewBrief(nonce), nonce)).toBeNull()
    expect(readVerdict('RADAR-REVIEW ffffff: pass — elsewhere', nonce)).toBeNull()
  })

  it('ties the nonce to when the review was started', () => {
    expect(reviewNonce(at('review'))).toBeNull()
    const a = reviewNonce(at('review', { started: { review: iso(NOW) } }))
    const b = reviewNonce(at('review', { started: { review: iso(NOW + 1) } }))
    expect(a).toMatch(/^[0-9a-f]{6}$/)
    expect(a).not.toBe(b)
  })
})

describe('Test', () => {
  it('is the person’s, at the preview, until they mark it tested', () => {
    const view = stepView({ kind: 'issue' }, at('test'), { services: [frontend] })!
    expect(view).toMatchObject({
      ball: 'you',
      line: 'Start the preview and test it at http://localhost:7473',
      action: { id: 'tested', label: 'Mark tested' },
      place: { kind: 'preview' },
    })
    expect(
      advance(at('test'), { services: [frontend], tested: { at: iso(NOW) } }, NOW).state.step,
    ).toBe('pr')
  })

  it('marked tested goes on to Pull request and no further', () => {
    const tested = markTested(at('test'), NOW)
    expect(tested).toMatchObject({ step: 'pr' })
    expect(tested.history.at(-1)).toEqual({ step: 'pr', at: iso(NOW), by: 'you' })
    expect(tested.started).toBeUndefined()
  })

  it('is skipped when the task has no preview, unless the person put it there', () => {
    expect(advance(at('test'), { services: [] }, NOW).state.step).toBe('pr')
    const steered = steer(at('review'), 'test', NOW)
    expect(advance(steered, { services: [] }, NOW).state.step).toBe('test')
    // Services not read yet: nothing is skipped.
    expect(advance(at('test'), {}, NOW).changed).toBe(false)
  })
})

describe('Pull request', () => {
  it('waits for the person’s click, then for the task, and moves on once the PR exists', () => {
    const dash = { task: 'd1', state: 'idle' } as const
    expect(stepView({ kind: 'issue' }, at('pr'), { dash })!).toMatchObject({
      ball: 'you',
      action: { id: 'open-pr', label: 'Open the PR' },
    })
    const asked = at('pr', { started: { pr: iso(NOW) } })
    expect(stepView({ kind: 'issue' }, asked, { dash: { ...dash, state: 'working' } })!.ball).toBe(
      'agent',
    )
    expect(advance(asked, { dash, pr: pr() }, NOW).state).toMatchObject({ step: 'merge', pr: 7 })
    // An old pull request on the branch is not this one.
    expect(advance(asked, { dash, pr: pr({ state: 'merged' }) }, NOW).changed).toBe(false)
  })

  it('never opens the pull request by itself', () => {
    const r = advance(at('pr'), { dash: { task: 'd1', state: 'idle' } }, NOW)
    expect(r.changed).toBe(false)
    expect(r.start).toBeUndefined()
  })
})

describe('Merge', () => {
  const mine = (over: Partial<NonNullable<Evidence['pr']>> = {}) =>
    pr({ mine: true, headOid: 'abc', ...over })
  const merging = (over: Partial<WorkflowState> = {}) => at('merge', { pr: 7, ...over })

  it.each([
    [{ checks: 'passing' }, 'you', 'merge'],
    [{ checks: 'passing', approved: true }, 'you', 'merge'],
    [{ checks: 'pending' }, 'world', null],
    [{ checks: 'passing', reviewRequested: true }, 'world', 'merge'],
    [{ checks: 'failing' }, 'you', null],
    [{ checks: 'passing', changesRequested: true }, 'you', null],
    [{ checks: 'passing', conflicting: true }, 'you', null],
    [{ draft: true }, 'you', 'request-review'],
    [{ checks: 'passing', mine: false, author: 'alice' }, 'world', null],
  ] as const)('a pull request %o puts the ball on %s', (over, ball, action) => {
    const view = stepView({ kind: 'issue' }, merging(), { pr: mine(over) })!
    expect(view.ball).toBe(ball)
    expect(view.action?.id ?? null).toBe(action)
    expect(view.place?.kind).toBe('github')
  })

  it('says what holds it in the line', () => {
    const line = (over: Partial<NonNullable<Evidence['pr']>>) =>
      stepView({ kind: 'issue' }, merging(), { pr: mine(over) })!.line
    expect(line({ checks: 'pending' })).toBe('#7: checks running · no review asked')
    expect(line({ checks: 'passing', changesRequested: true })).toBe(
      '#7: checks passing · changes requested',
    )
    expect(line({ mine: false, author: 'alice' })).toMatch(/^Opened by alice/)
  })

  it('offers a review asked of me no merge, at GitHub', () => {
    expect(stepView({ kind: 'review' }, merging(), { pr: pr({ mine: false }) })).toMatchObject({
      ball: 'you',
      line: expect.stringMatching(/^Review requested from you/),
      action: null,
      place: { kind: 'github' },
    })
  })

  it('follows the first open pull request when placed before it was read', () => {
    expect(advance(at('merge'), { pr: mine() }, NOW).state.pr).toBe(7)
    expect(advance(at('merge'), { pr: mine({ state: 'merged' }) }, NOW).changed).toBe(false)
  })

  it('moves on when its own pull request merged, and says when it closed unmerged', () => {
    expect(advance(merging(), { pr: mine({ state: 'merged' }) }, NOW).state.step).toBe('deploy')
    const closed = advance(merging(), { pr: mine({ state: 'closed' }) }, NOW)
    expect(closed.state).toMatchObject({
      step: 'merge',
      note: { step: 'merge', text: 'Closed without merging', ok: false },
    })
    expect(advance(closed.state, { pr: mine({ state: 'closed' }) }, NOW).changed).toBe(false)
  })

  it('finishes nothing for another pull request, or one that is not mine', () => {
    const other = mine({ state: 'merged', number: 3 })
    expect(advance(merging(), { pr: other }, NOW).changed).toBe(false)
    expect(advance(merging(), { pr: mine({ state: 'merged', mine: false }) }, NOW).changed).toBe(
      false,
    )
  })

  it('never merges by itself', () => {
    const r = advance(merging(), { pr: mine({ checks: 'passing', approved: true }) }, NOW)
    expect(r).toMatchObject({ changed: false })
  })
})

describe('Deploy', () => {
  it('is finished as soon as merged, once', () => {
    const ev = { pr: pr({ state: 'merged', mine: true }) }
    const merged = advance(at('merge', { pr: 7 }), ev, NOW)
    expect(merged).toMatchObject({
      done: true,
      state: { step: 'deploy', started: { deploy: iso(NOW) } },
    })
    expect(advance(merged.state, ev, NOW)).toMatchObject({ changed: false })
  })

  it('comes back to the person when the close failed', () => {
    const failed = at('deploy', {
      pr: 7,
      started: { deploy: iso(NOW) },
      note: {
        step: 'deploy',
        text: 'Merged, but Radar could not close it: no',
        at: iso(NOW),
        ok: false,
      },
    })
    expect(stepView({ kind: 'issue' }, failed, {})).toMatchObject({
      ball: 'you',
      line: 'Merged, but Radar could not close it: no',
    })
  })
})

describe('steering', () => {
  it('moves to the next, the one before, or one by name, and holds', () => {
    expect(steer(at('build'), 'next', NOW)).toMatchObject({
      step: 'review',
      steered: { at: iso(NOW) },
    })
    expect(steer(at('test'), 'back', NOW).step).toBe('review')
    expect(steer(at('build'), 'merge', NOW).history.at(-1)).toEqual({
      step: 'merge',
      at: iso(NOW),
      by: 'you',
    })
    // At either end it stays.
    expect(steer(at('build'), 'back', NOW).step).toBe('build')
    expect(steer(at('deploy'), 'next', NOW).step).toBe('deploy')
  })

  it('is never moved back by evidence', () => {
    // Steered past Build: a Dash task at work does not bring it back.
    const ahead = steer(at('build'), 'test', NOW)
    const r = advance(ahead, { dash: { task: 'd1', state: 'working' }, services: [frontend] }, NOW)
    expect(r.state.step).toBe('test')
  })

  it('never skips a step of the person’s but by its own evidence', () => {
    // A pull request exists, but Test waits for the person's word.
    expect(advance(at('test'), { pr: pr(), services: [frontend] }, NOW).state.step).toBe('test')
  })

  it('onto Review runs the review again, once', () => {
    const passed = at('test', { started: { review: iso(NOW - 5000), preview: iso(NOW - 5000) } })
    const back = steer(passed, 'review', NOW)
    expect(back.started).toBeUndefined()
    const dash = { task: 'd1', state: 'idle', sent: true, changes: true } as const
    const r = advance(back, { dash }, NOW)
    expect(r.start).toBe('review')
    // The old verdict is not this review's.
    expect(reviewNonce(r.state)).not.toBe(reviewNonce(passed))
  })

  it('back to Build starts everything again, but never closes twice', () => {
    const far = at('merge', {
      pr: 7,
      started: { review: iso(NOW - 9), preview: iso(NOW - 9), pr: iso(NOW - 9), deploy: iso(NOW) },
    })
    const back = steer(far, 'build', NOW)
    expect(back.started).toEqual({ deploy: iso(NOW) })
    expect(back.pr).toBeUndefined()
    // Forward to Test keeps the review it had.
    const ahead = steer(at('review', { started: { review: iso(NOW - 9) } }), 'test', NOW)
    expect(ahead.started).toEqual({ review: iso(NOW - 9) })
  })

  it('switches workflow at its first step; plain has no steps to draw', () => {
    expect(switchWorkflow('code-change', NOW)).toMatchObject({
      step: 'build',
      steered: { at: iso(NOW) },
    })
    expect(stepView({ kind: 'issue' }, switchWorkflow('plain', NOW), {})).toBeNull()
  })
})

describe('the preview at Review and beside a pull request', () => {
  const mine = pr({ checks: 'passing', mine: true, headOid: 'abc' })
  const backend = { label: 'Backend', port: 10300, running: false, live: false }

  it('is offered at Merge and Pull request when the Dash task has a frontend', () => {
    const merge = stepView({ kind: 'pull-request' }, at('merge', { pr: 7 }), {
      pr: mine,
      branchTask: 'd9',
      services: [backend, frontend],
    })
    expect(merge?.place?.label).toBe('Open on GitHub')
    expect(merge?.preview).toEqual({
      label: 'Open the preview',
      running: false,
      where: 'http://localhost:7473',
    })
    const own = stepView({ kind: 'issue' }, at('pr'), {
      dash: { task: 'd1', state: 'idle' },
      services: [{ label: 'Frontend', port: 5173, running: true, live: true }],
    })
    expect(own?.preview).toEqual({
      label: 'Open the preview',
      running: true,
      where: 'localhost:5173',
    })
  })

  it('is not offered without a frontend, without a Dash task, or at Test or Deploy', () => {
    const view = (step: StepId, ev: Evidence) =>
      stepView({ kind: 'pull-request' }, at(step, { pr: 7 }), { pr: mine, ...ev })?.preview
    expect(view('merge', { branchTask: 'd9', services: [backend] })).toBeUndefined()
    expect(view('merge', { branchTask: 'd9', services: [] })).toBeUndefined()
    expect(view('merge', { services: [frontend] })).toBeUndefined()
    // An archived task of its own and none on the branch: nothing to run it.
    expect(
      view('merge', {
        dash: { task: 'd1', state: 'stopped', archived: true },
        services: [frontend],
      }),
    ).toBeUndefined()
    expect(view('test', { branchTask: 'd9', services: [frontend] })).toBeUndefined()
    expect(view('deploy', { branchTask: 'd9', services: [frontend] })).toBeUndefined()
  })

  it('is offered at Review too, with the pull request the work is in', () => {
    const note = { step: 'review' as const, text: 'Two findings', at: iso(NOW), ok: false }
    const state = at('review', { started: { review: iso(NOW - 5000) }, note })
    const ev: Evidence = {
      dash: { task: 'd1', state: 'idle' },
      services: [frontend],
      pr: pr(),
    }
    const view = stepView({ kind: 'issue' }, state, ev)
    expect(view).toMatchObject({
      step: 'review',
      ball: 'you',
      action: { id: 'review-again' },
      preview: { label: 'Open the preview', running: false, where: 'http://localhost:7473' },
      pr: 'https://github.com/o/r/pull/7',
    })
    // Offering it changes nothing else of the step.
    const { preview: _p, ...rest } = view!
    const { services: _s, ...without } = ev
    expect(rest).toEqual(stepView({ kind: 'issue' }, state, without))
    // The pull request is named at Review only.
    expect(stepView({ kind: 'issue' }, at('test'), ev)?.pr).toBeUndefined()
  })

  it('starts only the backends behind it, by their label', () => {
    const db = { label: 'Postgres', port: 5432, running: false, live: false }
    const api = { label: 'API', port: 8000, running: true, live: true }
    expect(backendsOf({ services: [backend, frontend, db, api] }, frontend)).toEqual([backend, api])
  })

  describe('the Dash task on its branch', () => {
    const item = {
      kind: 'pull-request' as const,
      repo: 'syv-ai/flows',
      branch: 'side-view-guide',
    }
    const task = { task: 'd9', branch: 'side-view-guide', repo: 'syv-ai/flows' }

    it('is the one in the same repository on exactly its head branch', () => {
      expect(branchTaskOf(item, [{ ...task, task: 'd0', branch: 'side-view' }, task])).toBe('d9')
      expect(branchTaskOf({ ...item, repo: 'Syv-AI/Flows' }, [task])).toBe('d9')
      expect(branchTaskOf({ ...item, kind: 'review' }, [task])).toBe('d9')
    })

    it('is none in another repository, or where either repository is unknown', () => {
      expect(branchTaskOf(item, [{ ...task, repo: 'syv-ai/other' }])).toBeUndefined()
      expect(branchTaskOf(item, [{ task: 'd9', branch: 'side-view-guide' }])).toBeUndefined()
      expect(branchTaskOf({ kind: 'pull-request', branch: 'side-view-guide' }, [task])).toBe(
        undefined,
      )
    })

    it('is never on a default branch', () => {
      const main = { ...task, branch: 'main' }
      expect(branchTaskOf({ ...item, branch: 'main' }, [main])).toBeUndefined()
      expect(branchTaskOf({ ...item, branch: '' }, [{ ...task, branch: '' }])).toBeUndefined()
    })

    it('is never an archived one', () => {
      expect(branchTaskOf(item, [{ ...task, archived: true }])).toBeUndefined()
    })

    it('is looked for only for a pull request', () => {
      expect(branchTaskOf({ ...item, kind: 'issue' }, [task])).toBeUndefined()
      expect(branchTaskOf({ ...item, kind: 'branch' }, [task])).toBeUndefined()
    })
  })

  it('never moves a step, nor starts anything', () => {
    const services = [frontend]
    // At Merge: the pull request decides, the task on its branch nothing.
    const merging = at('merge', { pr: 7 })
    expect(advance(merging, { pr: mine, branchTask: 'd9', services }, NOW)).toEqual({
      state: merging,
      changed: false,
    })
    // At Pull request with none open yet: nobody is asked to open one.
    const opening = at('pr')
    expect(advance(opening, { branchTask: 'd9', services }, NOW)).toEqual({
      state: opening,
      changed: false,
    })
    // And the line and action are those it had without it.
    const without = stepView({ kind: 'pull-request' }, at('merge', { pr: 7 }), { pr: mine })
    const withIt = stepView({ kind: 'pull-request' }, at('merge', { pr: 7 }), {
      pr: mine,
      branchTask: 'd9',
      services: [frontend],
    })
    const { preview: _p, ...rest } = withIt!
    expect(rest).toEqual(without)
  })
})

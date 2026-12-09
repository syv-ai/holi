/**
 * One task's path (docs/features/radar.md, Workflows): steps skipped by the
 * person's word, steps of their own put in, Radar's guess at a workflow and
 * the word rule it reads, and what each never does by itself: start a
 * skipped step's work, move past a step of the person's own, act on a guess.
 */
import { describe, expect, it } from 'vitest'
import { printOf, restorePrint } from '../shared/receipts'
import { EMPTY_STATE, type RadarState } from '../shared/signal'
import {
  addStep,
  advance,
  confirmGuess,
  doneStep,
  flowStateOf,
  guessed,
  guessWorkflow,
  handedOff,
  isRefused,
  markTested,
  pathOf,
  pathText,
  readsAsCode,
  released,
  removeStep,
  reviewNonce,
  skipStep,
  steer,
  stepView,
  unskipStep,
  type Evidence,
  type Refused,
  type StepId,
  type WorkflowState,
} from '../shared/workflow'

const NOW = Date.parse('2026-12-08T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

const at = (step: WorkflowState['step'], over: Partial<WorkflowState> = {}): WorkflowState => ({
  workflow: 'code-change',
  step,
  history: [{ step, at: iso(NOW - 60_000), by: 'radar' }],
  ...over,
})

const pr = (over: Partial<NonNullable<Evidence['pr']>> = {}): NonNullable<Evidence['pr']> => ({
  url: 'https://github.com/o/r/pull/7',
  number: 7,
  state: 'open',
  mine: true,
  ...over,
})

/** The state, or the test fails saying why it was refused. */
function ok(r: WorkflowState | Refused): WorkflowState {
  if (isRefused(r)) throw new Error(`refused: ${r.refused}`)
  return r
}

const issue = { kind: 'issue' as const }

/** A Dash task that has had its turn for Build and holds work, sent from
 *  Radar: everything Radar needs to start a review by itself. */
const turned: Evidence = {
  dash: { task: 'd1', state: 'idle', worked: true, changes: true, sent: true },
  services: [{ label: 'Frontend', running: false, live: false }],
}

describe('the word rule', () => {
  it.each([
    'Fix the login on mobile',
    'Bug in the export',
    'Implement the CSV endpoint',
    'New feature: dark mode',
    'Refactor the sync',
    'Deploy the new site',
    'Look at PR #12 from Jens',
    'Merge the pull request for the export',
    'Make the UI calmer',
    'Ret fejlen i eksporten',
    // "Ret" first is an imperative, fix: the person's meeting asks read so.
    'Ret rådgiveren, så den svarer én gang',
    'Byg CSV-eksport til kunden',
    'Byg POC til portalen',
    'Fix the login bug',
    'Implementer login med Google',
    'Byg en ny side til kunden',
    'Udvikl en funktion til rapporten',
    'FIX THE LOGIN',
  ])('reads "%s" as code work', (title) => {
    expect(readsAsCode(title)).toBe(true)
  })

  it.each([
    'Send Jens the fix',
    'Reply to Anna about the bug',
    'Write to the client about the endpoint',
    'Svar Peter om fejlen',
    'Skriv til kunden om den nye funktion',
    'Mail the team about the deploy',
    'Book a meeting with Anna',
    'Fixture list for the football club',
    'Fejlrapport til bestyrelsen',
    'Prepare the board deck',
    // "ret" is quite, "kode" a code, "pr." per: words that are as often not code.
    'Det er ret vigtigt at ringe til Bo',
    'Ny kode til portalen',
    'Tilbud: 950 kr. pr. time',
    'Look at the pr from Jens',
    // An answer, or somebody else's work to review, is no code work of mine.
    'Answer Anna about the bug report',
    'Respond to the bug report',
    'Besvar Peter om fejlen',
    'Review PR #12',
    'Gennemgå PR #12 fra Jens',
    'Anmeld den nye funktion',
    '',
  ])('does not read "%s" as code work', (title) => {
    expect(readsAsCode(title)).toBe(false)
  })

  it('reads the description too, but the lead verb only from the title', () => {
    expect(readsAsCode('Look at the export', 'The CSV endpoint returns 500')).toBe(true)
    expect(readsAsCode('Send the export', 'The CSV endpoint returns 500')).toBe(false)
    // "write" alone is no message: writing code is code work.
    expect(readsAsCode('Write the endpoint for exports')).toBe(true)
    expect(readsAsCode('Tilbud til Anna', '950 kr. pr. time')).toBe(false)
    expect(readsAsCode('Look at it', 'See PR 12')).toBe(true)
    // "Ret" counts only as the title's first word.
    expect(readsAsCode('Ring til Bo', 'Ret rådgiveren')).toBe(false)
  })
})

describe('the guess', () => {
  const task = {
    id: 'tasks:fix',
    source: 'tasks' as const,
    kind: 'task' as const,
    title: 'Fix the login',
  }

  it('guesses code change for code work in a project that maps to Dash', () => {
    expect(guessWorkflow(task, true)).toBe('code-change')
    expect(guessWorkflow({ ...task, id: 'mail:m1#0', source: 'mail', kind: 'message' }, true)).toBe(
      'code-change',
    )
    expect(guessWorkflow({ ...task, source: 'meetings', kind: 'action-point' }, true)).toBe(
      'code-change',
    )
    expect(guessWorkflow({ ...task, source: 'notes', kind: 'checkbox' }, true)).toBe('code-change')
  })

  it('guesses nothing without both, nor for code sources, follow-ups or invites', () => {
    expect(guessWorkflow(task, false)).toBeNull()
    expect(guessWorkflow({ ...task, title: 'Prepare the board deck' }, true)).toBeNull()
    expect(guessWorkflow({ ...task, source: 'github', kind: 'issue' }, true)).toBeNull()
    expect(guessWorkflow({ ...task, source: 'dash', kind: 'dash-task' }, true)).toBeNull()
    expect(guessWorkflow({ ...task, source: 'chats', kind: 'conversation' }, true)).toBeNull()
    expect(guessWorkflow({ ...task, kind: 'follow-up' }, true)).toBeNull()
    expect(guessWorkflow({ ...task, source: 'calendar', kind: 'invite' }, true)).toBeNull()
  })

  it('judges a mail, a Discord message or a report by the ask’s own title, never its subject', () => {
    // Triage's ask, its subject the detail: "SV: Fejl i faktura" is no code work.
    const ask = {
      id: 'mail:m1#0',
      source: 'mail' as const,
      kind: 'message' as const,
      title: 'Tjek fakturaen',
      detail: 'SV: Fejl i faktura',
    }
    expect(guessWorkflow(ask, true)).toBeNull()
    expect(guessWorkflow({ ...ask, source: 'discord' }, true)).toBeNull()
    expect(guessWorkflow({ ...ask, source: 'mcp', kind: 'external' }, true)).toBeNull()
    expect(guessWorkflow({ ...ask, title: 'Answer Anna about the bug report' }, true)).toBeNull()
    // A message triage has not read: its title is the subject.
    expect(
      guessWorkflow({ ...ask, id: 'mail:m1', title: 'SV: Fejl i faktura', detail: '' }, true),
    ).toBeNull()
    // A vault task still reads its description.
    expect(guessWorkflow({ ...ask, id: 'tasks:t', source: 'tasks', kind: 'task' }, true)).toBe(
      'code-change',
    )
  })

  it('starts at Build, the person’s, shown as a guess, and holds where the default is plain', () => {
    const g = guessed('code-change', NOW)
    expect(g).toMatchObject({ step: 'build', guessed: true })
    expect(g.steered).toBeUndefined()
    const view = stepView(issue, g, {})!
    expect(view).toMatchObject({ step: 'build', ball: 'you', guessed: true, index: 0 })
    // A vault task follows plain by default: the guess stands all the same.
    expect(flowStateOf({ source: 'tasks', kind: 'task' }, g)).toBe(g)
  })

  it('never moves, starts, closes or tells anything while it is a guess', () => {
    const g = { ...guessed('code-change', NOW), step: 'review' as const }
    const r = advance(g, turned, NOW)
    expect(r).toEqual({ state: g, changed: false })
    const merging = { ...guessed('code-change', NOW), step: 'deploy' as const, pr: 7 }
    expect(advance(merging, { pr: pr({ state: 'merged' }) }, NOW).done).toBeUndefined()
  })

  it('is the person’s once confirmed, or once they change its step or path', () => {
    const g = guessed('code-change', NOW)
    const sure = confirmGuess(g, NOW + 1)
    expect(sure.guessed).toBeUndefined()
    expect(sure.steered).toEqual({ at: iso(NOW + 1) })
    expect(steer(g, 'next', NOW).guessed).toBeUndefined()
    expect(ok(skipStep(g, 'test', NOW)).guessed).toBeUndefined()
    expect(ok(addStep(g, 'Estimate', undefined, NOW)).guessed).toBeUndefined()
  })
})

describe('skipped steps', () => {
  it('are left out of the path, and the step line counts what is left', () => {
    const w = at('test', { skipped: ['review'] })
    expect(pathOf(w).map((s) => s.id)).toEqual(['build', 'test', 'pr', 'merge', 'deploy'])
    expect(stepView(issue, w, {})).toMatchObject({ index: 1, total: 5, skipped: ['review'] })
  })

  it('Review skipped: no review brief, and the ball goes to Test, never to an agent', () => {
    const w = at('build', { skipped: ['review'] })
    const r = advance(w, turned, NOW)
    expect(r.state.step).toBe('test')
    // Test's own preview, not a review.
    expect(r.start).toBe('preview')
    expect(r.state.started?.review).toBeUndefined()
    expect(stepView(issue, r.state, turned)?.ball).toBe('you')
  })

  it('Test skipped: no preview started, not even early at Review', () => {
    const w = at('review', { skipped: ['test'], started: { review: iso(NOW - 1000) } })
    const r = advance(w, turned, NOW)
    expect(r.start).toBeUndefined()
    expect(r.changed).toBe(false)
    const nonce = reviewNonce(w)!
    expect(nonce).not.toBeNull()
    const passed = advance(w, { ...turned, review: { ok: true, text: 'ok', at: iso(NOW) } }, NOW)
    expect(passed.state.step).toBe('pr')
    expect(passed.start).toBeUndefined()
  })

  it('skipping the step it is at moves it on, and forgets what was started from there', () => {
    const w = at('review', { started: { review: iso(NOW - 1000), preview: iso(NOW - 500) } })
    const next = ok(skipStep(w, 'review', NOW))
    expect(next).toMatchObject({ step: 'test', skipped: ['review'], steered: { at: iso(NOW) } })
    expect(next.history.at(-1)).toEqual({ step: 'test', at: iso(NOW), by: 'you' })
    // Review's start is kept (nothing reuses it now); Test's preview too.
    expect(next.started).toEqual({ review: iso(NOW - 1000), preview: iso(NOW - 500) })
  })

  it('refuses a skip twice, an unknown step, and skipping every step', () => {
    expect(isRefused(skipStep(at('build', { skipped: ['test'] }), 'test', NOW))).toBe(true)
    const almost = at('deploy', { skipped: ['build', 'review', 'test', 'pr', 'merge'] })
    expect(skipStep(almost, 'deploy', NOW)).toEqual({
      refused: 'that would leave it no step: make it plain instead',
    })
    expect(isRefused(skipStep(at('build', { workflow: 'plain' }), 'test', NOW))).toBe(true)
  })

  it('Merge skipped: the pull request opened is followed, and only that one merged finishes', () => {
    const w = at('pr', { skipped: ['merge'] })
    const opened = advance(w, { pr: pr() }, NOW)
    expect(opened.state).toMatchObject({ step: 'deploy', pr: 7 })
    expect(stepView(issue, opened.state, { pr: pr() })).toMatchObject({ ball: 'world' })
    const other = advance(opened.state, { pr: pr({ number: 8, state: 'merged' }) }, NOW)
    expect(other.done).toBeUndefined()
    const merged = advance(opened.state, { pr: pr({ state: 'merged' }) }, NOW)
    expect(merged.done).toBe(true)
    expect(merged.state.started?.deploy).toBe(iso(NOW))
  })

  it('Deploy skipped: merged at Merge finishes the work there, once', () => {
    const w = at('merge', { skipped: ['deploy'], pr: 7 })
    const merged = advance(w, { pr: pr({ state: 'merged' }) }, NOW)
    expect(merged).toMatchObject({ done: true, state: { step: 'merge' } })
    expect(advance(merged.state, { pr: pr({ state: 'merged' }) }, NOW).done).toBeUndefined()
  })

  it('Pull request, Merge and Deploy skipped: Test is the last step, and marking it tested is refused', () => {
    const w = at('test', { skipped: ['pr', 'merge', 'deploy'] })
    expect(markTested(w, NOW)).toBe(w)
  })

  it('a step skipped while the item is at it (an undo, another machine) is passed over', () => {
    const w = at('review', { skipped: ['review'] })
    expect(advance(w, {}, NOW).state.step).toBe('test')
  })

  it('steering onto a skipped step is not done: it is put back first', () => {
    const w = at('build', { skipped: ['review'] })
    expect(steer(w, 'review', NOW)).toBe(w)
    expect(steer(w, 'next', NOW).step).toBe('test')
  })
})

describe('unskipping', () => {
  it('a step ahead is simply back in the path', () => {
    const w = at('build', { skipped: ['test'] })
    const next = ok(unskipStep(w, 'test', NOW))
    expect(next.step).toBe('build')
    expect(next.skipped).toBeUndefined()
  })

  it('a step the work is past goes back to it, with nothing old reused', () => {
    const w = at('merge', {
      skipped: ['review'],
      pr: 7,
      started: { pr: iso(NOW - 3000), preview: iso(NOW - 2000) },
    })
    const next = ok(unskipStep(w, 'review', NOW))
    expect(next).toMatchObject({ step: 'review', steered: { at: iso(NOW) } })
    expect(next.started).toBeUndefined()
    expect(next.pr).toBeUndefined()
  })

  it('refuses a step that is not skipped', () => {
    expect(isRefused(unskipStep(at('build'), 'test', NOW))).toBe(true)
  })
})

describe('steps of the person’s own', () => {
  it('go before the step it is at by default, and it goes to them', () => {
    const w = at('review', { started: { review: iso(NOW - 1000) } })
    const next = ok(addStep(w, 'Ask the client', undefined, NOW))
    expect(next.extra).toEqual([
      { id: 'x:ask-the-client', title: 'Ask the client', before: 'review' },
    ])
    expect(next.step).toBe('x:ask-the-client')
    // A pause, not a step back: the review told stays told.
    expect(next.started).toEqual({ review: iso(NOW - 1000) })
    expect(next.steered).toEqual({ at: iso(NOW) })
    const view = stepView(issue, next, { dash: { task: 'd1', state: 'idle' } })!
    expect(view).toMatchObject({
      step: 'x:ask-the-client',
      title: 'Ask the client',
      index: 1,
      total: 7,
      ball: 'you',
      line: 'Ask the client (your own step)',
      action: { id: 'done-step', label: 'Mark done' },
      place: { kind: 'dash' },
    })
    expect(view.steps[1]).toEqual({ id: 'x:ask-the-client', title: 'Ask the client', extra: true })
    expect(stepView(issue, next, {})?.place?.kind).toBe('source')
  })

  it('before a later step wait there, in the order put in; before an earlier one is refused', () => {
    const w = at('build')
    const one = ok(addStep(w, 'Estimate', 'test', NOW))
    expect(one.step).toBe('build')
    const two = ok(addStep(one, 'Estimate', 'test', NOW))
    expect(two.extra?.map((x) => x.id)).toEqual(['x:estimate', 'x:estimate-2'])
    expect(pathOf(two).map((s) => s.id)).toEqual([
      'build',
      'review',
      'x:estimate',
      'x:estimate-2',
      'test',
      'pr',
      'merge',
      'deploy',
    ])
    expect(isRefused(addStep(at('test'), 'Estimate', 'build', NOW))).toBe(true)
    expect(isRefused(addStep(w, '  ', undefined, NOW))).toBe(true)
  })

  it('are never passed by evidence, and never done by Radar', () => {
    const w = ok(addStep(at('review'), 'Estimate', 'test', NOW))
    const reviewed: Evidence = {
      dash: { task: 'd1', state: 'idle', sent: true, changes: true },
      review: { ok: true, text: 'ok', at: iso(NOW) },
    }
    const started = { ...w, started: { review: iso(NOW - 1000), preview: iso(NOW - 900) } }
    const r = advance(started, reviewed, NOW)
    expect(r.state.step).toBe('x:estimate')
    // Every kind of evidence at once moves it no further.
    const everything: Evidence = {
      ...reviewed,
      tested: { at: iso(NOW) },
      pr: pr({ state: 'merged' }),
      services: [],
    }
    const again = advance({ ...r.state, pr: 7 }, everything, NOW + 1)
    expect(again).toMatchObject({ changed: false, state: { step: 'x:estimate' } })
    expect(again.done).toBeUndefined()
    expect(again.state.extra?.[0]?.done).toBeUndefined()
  })

  it('done, it goes on, and evidence held back meanwhile counts from there', () => {
    const w = ok(addStep(at('build'), 'Estimate', undefined, NOW))
    expect(w.step).toBe('x:estimate')
    // A pull request opened while the estimate was undone.
    const held = advance(w, { pr: pr() }, NOW + 1000)
    expect(held.state.step).toBe('x:estimate')
    const done = ok(doneStep(w, NOW + 2000))
    expect(done.step).toBe('build')
    expect(done.extra?.[0]?.done).toBe(iso(NOW + 2000))
    expect(done.history.at(-1)).toEqual({ step: 'build', at: iso(NOW + 2000), by: 'you' })
    expect(advance(done, { pr: pr() }, NOW + 3000).state.step).not.toBe('build')
    expect(stepView(issue, done, {})).toMatchObject({ index: 1, total: 7 })
    // Next passes over it; back goes to it, and it is not done any more.
    const back = steer(done, 'back', NOW + 4000)
    expect(back.step).toBe('x:estimate')
    expect(back.extra?.[0]?.done).toBeUndefined()
    expect(isRefused(doneStep(at('build'), NOW))).toBe(true)
  })

  it('the pull request recorded is still the only one that finishes the work', () => {
    const w = ok(addStep(at('merge', { pr: 7 }), 'Tell the client', 'deploy', NOW))
    const merged = advance(w, { pr: pr({ state: 'merged' }) }, NOW)
    expect(merged.state).toMatchObject({ step: 'x:tell-the-client', pr: 7 })
    expect(merged.done).toBeUndefined()
    const done = ok(doneStep(merged.state, NOW + 1000))
    expect(advance(done, { pr: pr({ number: 9, state: 'merged' }) }, NOW).done).toBeUndefined()
    expect(advance(done, { pr: pr({ state: 'merged' }) }, NOW).done).toBe(true)
  })

  it('taken out, the item at one goes on to the next step', () => {
    const w = ok(addStep(at('build'), 'Estimate', undefined, NOW))
    const out = ok(removeStep(w, 'x:estimate', NOW + 1000))
    expect(out.step).toBe('build')
    expect(out.extra).toBeUndefined()
    // By the person's hand, as Mark done goes on: not steered there.
    expect(out.history.at(-1)).toEqual({ step: 'build', at: iso(NOW + 1000), by: 'you' })
    expect(out.steered).toEqual(w.steered)
    const ahead = ok(addStep(at('build'), 'Estimate', 'pr', NOW))
    expect(ok(removeStep(ahead, 'x:estimate', NOW)).step).toBe('build')
    expect(isRefused(removeStep(at('build'), 'x:nope', NOW))).toBe(true)
  })
})

describe('a step put in before the one it is at is a pause', () => {
  const review = at('review', {
    started: { review: iso(NOW - 5000), preview: iso(NOW - 4000) },
    task: 'd1',
  })
  const telling: Evidence = { ...turned, services: [] }

  it('taken out again, back at Review nothing is told twice', () => {
    const paused = ok(addStep(review, 'Ask the client', undefined, NOW))
    const back = ok(removeStep(paused, 'x:ask-the-client', NOW + 1000))
    expect(back.step).toBe('review')
    expect(back.started).toEqual(review.started)
    const r = advance(back, telling, NOW + 2000)
    expect(r.start).toBeUndefined()
    expect(reviewNonce(back)).toBe(reviewNonce(review))
  })

  it('marked done, back at Review nothing is told twice, and its findings are still there', () => {
    const noted = {
      ...review,
      note: { step: 'review' as const, text: 'tests fail', at: iso(NOW - 100), ok: false },
    }
    const paused = ok(addStep(noted, 'Estimate', 'review', NOW))
    expect(paused.step).toBe('x:estimate')
    const back = ok(doneStep(paused, NOW + 1000))
    expect(back).toMatchObject({ step: 'review', started: review.started })
    expect(back.note?.text).toBe('tests fail')
    expect(advance(back, telling, NOW + 2000).start).toBeUndefined()
  })

  it('at Build, the agent’s turn seen there still counts once it is back', () => {
    const built = at('build', { worked: iso(NOW - 3000) })
    const paused = ok(addStep(built, 'Estimate', undefined, NOW))
    const back = ok(doneStep(paused, NOW + 1000))
    expect(back.worked).toBe(iso(NOW - 3000))
    const idle: Evidence = { dash: { task: 'd1', state: 'idle', changes: true, sent: true } }
    expect(advance(back, idle, NOW + 2000).state.step).not.toBe('build')
  })

  it('steered on from it with Next step, back at Review nothing is told twice', () => {
    const paused = ok(addStep(review, 'Ask the client', undefined, NOW))
    const on = steer(paused, 'next', NOW + 1000)
    expect(on).toMatchObject({
      step: 'review',
      started: review.started,
      steered: { at: iso(NOW + 1000) },
    })
    expect(advance(on, telling, NOW + 2000).start).toBeUndefined()
  })

  it('a real step back still forgets: steered back onto Review, it is reviewed again', () => {
    const atTest = at('test', { started: { review: iso(NOW - 5000) } })
    const back = steer(atTest, 'review', NOW)
    expect(back.started).toBeUndefined()
    const r = advance(back, telling, NOW + 1000)
    expect(r.start).toBe('review')
  })
})

describe('nothing after the step', () => {
  const alone: StepId[] = ['pr', 'merge', 'deploy']

  it('Test last: no Mark tested, which would be refused; Done closes it instead', () => {
    const view = stepView(issue, at('test', { skipped: alone }), {})!
    expect(view).toMatchObject({
      last: true,
      ball: 'you',
      line: 'Test it, then close it: nothing follows Test',
      action: { id: 'close', label: 'Done' },
    })
    const running: Evidence = {
      dash: { task: 'd1', state: 'idle' },
      services: [{ label: 'Frontend', url: 'http://localhost:5173', running: true, live: true }],
    }
    expect(stepView(issue, at('test', { skipped: alone }), running)?.line).toBe(
      'Test it at http://localhost:5173, then close it: nothing follows Test',
    )
    // With a step after it, as before.
    expect(stepView(issue, at('test'), {})).toMatchObject({ action: { id: 'tested' } })
    expect(stepView(issue, at('test'), {})?.last).toBeUndefined()
  })

  it('a step of the person’s own last, done: Done closes it', () => {
    const w = ok(addStep(at('deploy'), 'Tell the client', undefined, NOW))
    expect(stepView(issue, w, {})).toMatchObject({ action: { id: 'done-step' } })
    expect(stepView(issue, w, {})?.last).toBeUndefined()
    const lastOwn = ok(addStep(at('test', { skipped: alone }), 'Tell the client', 'test', NOW))
    const done = ok(doneStep(lastOwn, NOW + 1000))
    expect(done.step).toBe('test')
    const final = {
      ...at('test', { skipped: ['test', 'pr', 'merge', 'deploy'] as StepId[] }),
      step: 'x:tell' as const,
      extra: [{ id: 'x:tell' as const, title: 'Tell', before: 'test' as const, done: iso(NOW) }],
    }
    expect(stepView(issue, final, {})).toMatchObject({
      last: true,
      action: { id: 'close', label: 'Done' },
    })
  })

  it('Build last, built: Done; Review last, passed: Done', () => {
    const only = ['review', 'test', 'pr', 'merge', 'deploy'] as StepId[]
    const built: Evidence = { dash: { task: 'd1', state: 'idle', worked: true, changes: true } }
    expect(stepView(issue, at('build', { skipped: only }), built)).toMatchObject({
      last: true,
      ball: 'you',
      action: { id: 'close' },
    })
    // Still at work: the agent's, nothing to close yet.
    const working: Evidence = { dash: { task: 'd1', state: 'working' } }
    expect(stepView(issue, at('build', { skipped: only }), working)).toMatchObject({
      ball: 'agent',
      action: null,
    })
    const reviewed = at('review', {
      skipped: ['test', 'pr', 'merge', 'deploy'],
      started: { review: iso(NOW - 1000) },
    })
    const passed: Evidence = {
      dash: { task: 'd1', state: 'idle', sent: true, changes: true },
      review: { ok: true, text: 'ok', at: iso(NOW) },
    }
    expect(stepView(issue, reviewed, passed)).toMatchObject({ action: { id: 'close' } })
  })
})

describe('dead ends after skips', () => {
  it('Merge skipped, the pull request merged by someone else and not mine: the person closes it', () => {
    const w = at('deploy', { skipped: ['merge'], pr: 7 })
    const theirs = pr({ state: 'merged', mine: false, author: 'jens', mergedBy: 'jens' })
    const r = advance(w, { pr: theirs }, NOW)
    expect(r.done).toBeUndefined()
    expect(stepView(issue, w, { pr: theirs })).toMatchObject({
      ball: 'you',
      line: 'Merged by jens: close it when done',
      action: { id: 'close', label: 'Done' },
    })
    // Mine, merged by whoever: finished, the same close as a merge of mine.
    const mine = pr({ state: 'merged', mergedBy: 'jens' })
    expect(advance(w, { pr: mine }, NOW).done).toBe(true)
  })

  it('Merge and Deploy skipped, the pull request merged: never back to Open the PR', () => {
    const w = at('pr', { skipped: ['merge', 'deploy'], pr: 7 })
    const theirs = pr({ state: 'merged', mine: false })
    const view = stepView(issue, w, { pr: theirs, dash: { task: 'd1', state: 'idle' } })!
    expect(view.action?.id).not.toBe('open-pr')
    expect(view).toMatchObject({ line: 'Merged: close it when done', action: { id: 'close' } })
    const mine = stepView(issue, w, { pr: pr({ state: 'merged' }) })!
    expect(mine.action).toBeNull()
    expect(advance(w, { pr: pr({ state: 'merged' }) }, NOW).done).toBe(true)
    const closed = stepView(issue, w, {
      pr: pr({ state: 'closed' }),
      dash: { task: 'd1', state: 'idle' },
    })!
    expect(closed).toMatchObject({ line: '#7 was closed without merging', action: null })
  })

  it('Deploy skipped, someone else’s pull request merged at Merge: the person closes it', () => {
    const w = at('merge', { skipped: ['deploy'], pr: 7 })
    const theirs = pr({ state: 'merged', mine: false, mergedBy: 'anna' })
    expect(advance(w, { pr: theirs }, NOW).done).toBeUndefined()
    expect(stepView(issue, w, { pr: theirs })).toMatchObject({
      line: 'Merged by anna: close it when done',
      action: { id: 'close' },
    })
  })
})

describe('a hold on Radar’s own starts', () => {
  it('at Review held, no review is told: the person starts it', () => {
    const w = at('review', { held: true })
    const r = advance(w, turned, NOW)
    expect(r.start).toBeUndefined()
    expect(stepView(issue, w, turned)).toMatchObject({
      ball: 'you',
      line: 'Start the review when it is ready',
      action: { id: 'start-review' },
    })
  })

  it('at Test held, no preview is started', () => {
    expect(advance(at('test', { held: true }), turned, NOW).start).toBeUndefined()
  })

  it('let go when handed off from Radar, the guess confirmed too', () => {
    const w = { ...guessed('code-change', NOW), held: true as const }
    const sent = handedOff(w, NOW + 1)
    expect(sent.held).toBeUndefined()
    expect(sent.guessed).toBeUndefined()
    expect(released(at('build'))).toEqual(at('build'))
  })
})

describe('a task’s path in words, for the chat', () => {
  it('says the step, how far along, its own steps, what is skipped and a guess', () => {
    const w = ok(addStep(at('build', { skipped: ['test'] as StepId[] }), 'Estimate', 'review', NOW))
    const view = stepView(issue, { ...w, step: 'review', guessed: true }, {})!
    expect(pathText(view)).toBe('Review 3/6 · own: x:estimate · skipped: test · guessed')
    expect(pathText(stepView(issue, at('build'), {})!)).toBe('Build 1/6')
    expect(pathText(undefined)).toBeNull()
  })
})

describe('undo of a path change', () => {
  it('puts the path back, but keeps what Radar started since marked started', () => {
    const was = at('review')
    const before: RadarState = { ...EMPTY_STATE, workflows: { 'github:I1': was } }
    const print = printOf(before, 'github:I1', { workflow: true })
    const skipped = ok(skipStep(was, 'review', NOW))
    const since: RadarState = {
      ...before,
      workflows: { 'github:I1': { ...skipped, started: { preview: iso(NOW + 1000) } } },
    }
    const back = restorePrint(since, print).workflows['github:I1']!
    expect(back.step).toBe('review')
    expect(back.skipped).toBeUndefined()
    expect(back.started).toEqual({ preview: iso(NOW + 1000) })
  })
})

describe('the step line', () => {
  it('shows the task’s actual path, own steps in place and skipped ones left out', () => {
    const w = ok(addStep(at('build', { skipped: ['test'] as StepId[] }), 'Estimate', 'pr', NOW))
    expect(pathOf(w)).toEqual([
      { id: 'build', title: 'Build' },
      { id: 'review', title: 'Review' },
      { id: 'x:estimate', title: 'Estimate', extra: true },
      { id: 'pr', title: 'Pull request' },
      { id: 'merge', title: 'Merge' },
      { id: 'deploy', title: 'Deploy' },
    ])
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { FoundationModelsEvent } from '../app/foundation-models.ios'
import { createNoteAssistance } from '../app/note-assistance'
import type { NoteDraftHandle, NoteDraftState } from '../app/note-drafts'

function draft(body = 'unsaved text') {
  let state: NoteDraftState = {
    currentLFBody: body,
    savedSource: 'saved source',
    dirty: true,
    saving: false,
    durability: 'durable-draft',
    editable: true,
  }
  const listeners = new Set<(state: NoteDraftState) => void>()
  const handle: NoteDraftHandle = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    change: vi.fn(),
    flush: vi.fn(async () => {}),
    retry: vi.fn(async () => {}),
  }
  return {
    handle,
    update(next: Partial<NoteDraftState>) {
      state = { ...state, ...next }
      for (const listener of [...listeners]) listener(state)
    },
  }
}

function fixture(availability: () => 'available' | 'unknown' = () => 'available') {
  const starts: Array<{
    prompt: string
    event(event: FoundationModelsEvent): void
    cancel: ReturnType<typeof vi.fn>
  }> = []
  const summary = createNoteAssistance({
    availability,
    start(prompt, event) {
      const request = { prompt, event, cancel: vi.fn() }
      starts.push(request)
      return request
    },
  })
  return { summary, starts }
}

const owner = {}

describe('createNoteAssistance', () => {
  it('explains only a validated selection from the matching unsaved UTF-16 draft', () => {
    const note = draft('saved sentinel\n🙂 drafted\npassage\nbody sentinel')
    const f = fixture()
    const body = note.handle.getState().currentLFBody
    const location = body.indexOf('🙂 drafted')
    f.summary.explainSelection({
      owner,
      draft: note.handle,
      isCurrent: () => true,
      selection: { body, location, length: '🙂 drafted\npassage'.length },
    })
    expect(f.starts).toHaveLength(1)
    expect(f.starts[0]?.prompt).toContain('🙂 drafted\npassage')
    expect(f.starts[0]?.prompt).not.toContain('saved sentinel')
    expect(f.starts[0]?.prompt).not.toContain('body sentinel')
    expect(f.starts[0]?.prompt).not.toContain('saved source')
    expect(note.handle.change).not.toHaveBeenCalled()
    expect(note.handle.flush).not.toHaveBeenCalled()
    expect(note.handle.retry).not.toHaveBeenCalled()
  })

  it('keeps explanation output fenced by draft changes, cancellation and completion', () => {
    const note = draft('before chosen after')
    const f = fixture()
    const explain = () =>
      f.summary.explainSelection({
        owner,
        draft: note.handle,
        isCurrent: () => true,
        selection: { body: 'before chosen after', location: 7, length: 6 },
      })
    explain()
    f.starts[0]!.event({ requestId: 'explanation', kind: 'snapshot', text: 'partial' })
    expect(f.summary.getState()).toMatchObject({
      phase: 'running',
      text: 'partial',
      kind: 'explanation',
    })
    f.summary.cancel(owner)
    f.starts[0]!.event({ requestId: 'explanation', kind: 'complete', text: 'late' })
    expect(f.summary.getState()).toEqual({ phase: 'idle', text: '' })

    explain()
    f.starts[1]!.event({ requestId: 'new', kind: 'complete', text: 'meaning' })
    expect(f.summary.getState()).toMatchObject({
      phase: 'complete',
      text: 'meaning',
      kind: 'explanation',
    })
    note.update({ savedSource: 'new saved source' })
    expect(f.summary.getState()).toEqual({ phase: 'idle', text: '' })
  })

  it('refuses mismatched, empty and out-of-range selections before availability', () => {
    const availability = vi.fn(() => 'available' as const)
    const f = fixture(availability)
    const note = draft('A🙂B')
    for (const selection of [
      { body: 'different', location: 0, length: 1 },
      { body: 'A🙂B', location: 0, length: 0 },
      { body: 'A🙂B', location: 99, length: 1 },
    ]) {
      f.summary.explainSelection({ owner, draft: note.handle, isCurrent: () => true, selection })
    }
    expect(availability).not.toHaveBeenCalled()
    expect(f.starts).toHaveLength(0)
  })

  it('lets the owning note dismiss unavailable and failed summaries', () => {
    const note = draft()
    const f = fixture(() => 'unknown')
    f.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    f.summary.cancel({})
    expect(f.summary.getState().phase).toBe('unavailable')
    f.summary.cancel(owner)
    expect(f.summary.getState().phase).toBe('idle')
    const failed = fixture()
    failed.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    failed.starts[0]!.event({ requestId: 'failed', kind: 'error', code: 'generation-error' })
    failed.summary.invalidate(owner)
    expect(failed.summary.getState().phase).toBe('idle')
  })
  it('cancels a request retired by a subscriber during a synchronous snapshot', () => {
    const request = { cancel: vi.fn() }
    let deliver: ((event: FoundationModelsEvent) => void) | undefined
    const summary = createNoteAssistance({
      availability: () => 'available',
      start(_prompt, event) {
        deliver = event
        event({ requestId: 'sync', kind: 'snapshot', text: 'partial' })
        return request
      },
    })
    const unsubscribe = summary.subscribe((state) => {
      if (state.phase === 'running' && state.text) summary.cancel(owner)
    })

    summary.summarise({ owner, draft: draft().handle, isCurrent: () => true })
    unsubscribe()
    expect(request.cancel).toHaveBeenCalledOnce()
    deliver?.({ requestId: 'sync', kind: 'snapshot', text: 'late output' })
    expect(summary.getState()).toEqual({ phase: 'idle', text: '' })
  })

  it('starts only on explicit request with unsaved body and never writes the draft', () => {
    const f = fixture()
    const note = draft()
    expect(f.starts).toHaveLength(0)
    f.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    expect(f.starts).toHaveLength(1)
    expect(f.starts[0]?.prompt).toContain('unsaved text')
    expect(f.starts[0]?.prompt).not.toContain('saved source')
    expect(note.handle.change).not.toHaveBeenCalled()
    expect(note.handle.flush).not.toHaveBeenCalled()
  })

  it('abandons a restart superseded by a synchronous idle subscriber', () => {
    const f = fixture()
    const note = draft()
    f.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    const previous = f.starts[0]!
    let restarted = false
    const unsubscribe = f.summary.subscribe((state) => {
      if (state.phase !== 'idle' || restarted) return
      restarted = true
      f.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    })
    f.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    unsubscribe()
    expect(f.starts).toHaveLength(2)
    expect(previous.cancel).toHaveBeenCalledOnce()
    expect(f.summary.getState().phase).toBe('running')
    f.starts[1]!.event({ requestId: 'current', kind: 'snapshot', text: 'current result' })
    expect(f.summary.getState()).toEqual({ phase: 'running', text: 'current result' })
  })

  it('replaces cumulative snapshots and fences a superseded request, including same-owner restarts', () => {
    const f = fixture()
    const note = draft()
    f.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    const old = f.starts[0]!
    f.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    const current = f.starts[1]!
    expect(old.cancel).toHaveBeenCalledOnce()
    old.event({ requestId: 'old', kind: 'snapshot', text: 'stale' })
    current.event({ requestId: 'new', kind: 'snapshot', text: 'first revised' })
    current.event({ requestId: 'new', kind: 'snapshot', text: 'replacement' })
    expect(f.summary.getState()).toEqual({ phase: 'running', text: 'replacement' })
    current.event({ requestId: 'new', kind: 'complete', text: 'final' })
    current.event({ requestId: 'new', kind: 'snapshot', text: 'too late' })
    expect(f.summary.getState()).toEqual({ phase: 'complete', text: 'final' })
  })

  it('invalidates pending and completed results when body or saved source changes', () => {
    for (const field of ['currentLFBody', 'savedSource'] as const) {
      for (const completed of [false, true]) {
        const f = fixture()
        const note = draft()
        f.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
        if (completed) f.starts[0]!.event({ requestId: 'a', kind: 'complete', text: 'summary' })
        note.update({ [field]: field === 'savedSource' ? 'changed source' : 'changed body' })
        expect(f.summary.getState().phase).toBe('idle')
      }
    }
  })

  it('keeps owner-scoped cancellation away from another owner and invalidates when current is lost', () => {
    const f = fixture()
    const note = draft()
    const other = {}
    let current = true
    f.summary.summarise({ owner, draft: note.handle, isCurrent: () => current })
    f.summary.cancel(other)
    expect(f.summary.getState().phase).toBe('running')
    current = false
    f.starts[0]!.event({ requestId: 'a', kind: 'snapshot', text: 'late' })
    expect(f.summary.getState().phase).toBe('idle')
    expect(f.starts[0]!.cancel).toHaveBeenCalledOnce()
  })

  it('reports blocked, unavailable and model errors without retaining partial output', () => {
    const blocked = fixture()
    const note = draft('   ')
    blocked.summary.summarise({ owner, draft: note.handle, isCurrent: () => true })
    expect(blocked.starts).toHaveLength(0)

    const unavailable = fixture(() => 'unknown')
    unavailable.summary.summarise({ owner, draft: draft().handle, isCurrent: () => true })
    expect(unavailable.summary.getState().phase).toBe('unavailable')
    expect(unavailable.starts).toHaveLength(0)

    const failed = fixture()
    const retryable = draft()
    failed.summary.summarise({ owner, draft: retryable.handle, isCurrent: () => true })
    failed.starts[0]!.event({ requestId: 'a', kind: 'snapshot', text: 'partial' })
    failed.starts[0]!.event({ requestId: 'a', kind: 'error', code: 'failed' })
    expect(failed.summary.getState().phase).toBe('error')
    expect(failed.summary.getState().text).toBe('')
    failed.summary.summarise({ owner, draft: retryable.handle, isCurrent: () => true })
    expect(failed.starts).toHaveLength(2)
  })
})

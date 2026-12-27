import { describe, expect, it, vi } from 'vitest'
import { createNoteAgentController } from '../app/note-agent-controller'
import type { NoteAgentEvent, NoteAgentSession, NoteTool } from '../app/note-agent'
import type { NoteDraftHandle, NoteDraftState } from '../app/note-drafts'

function fixture(body = 'first passage second') {
  let state: NoteDraftState = {
    currentLFBody: body,
    savedSource: 'saved',
    dirty: true,
    saving: false,
    durability: 'durable-draft',
    editable: true,
  }
  const listeners = new Set<(value: NoteDraftState) => void>()
  const change = vi.fn((next: string) => {
    state = { ...state, currentLFBody: next }
    for (const listener of listeners) listener(state)
  })
  const draft: NoteDraftHandle = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      listener(state)
      return () => listeners.delete(listener)
    },
    change,
    async approveIfCurrent(expectedBody, expectedSource, next) {
      if (state.currentLFBody !== expectedBody || state.savedSource !== expectedSource) return false
      change(next)
      return true
    },
    flush: vi.fn(async () => {}),
    retry: vi.fn(async () => {}),
  }
  const runs: Array<{
    prompt: string
    tool(input: NoteTool): Promise<string>
    event(value: NoteAgentEvent): void
    cancel: ReturnType<typeof vi.fn>
  }> = []
  const session: NoteAgentSession = {
    start(prompt, tool, onEvent) {
      const active = { prompt, tool, event: onEvent, cancel: vi.fn() }
      runs.push(active)
      return active
    },
    dispose: vi.fn(),
  }
  const controller = createNoteAgentController(() => session)
  const states: Array<{ phase: string; text: string; source?: string }> = []
  controller.subscribe((value) => states.push(value))
  return { controller, draft, runs, change, states }
}

describe('createNoteAgentController', () => {
  it('answers vault questions with retrieved source paths and fences cancelled retrieval', async () => {
    let finish!: (value: {
      sources: { path: string; excerpt: string }[]
      incomplete: boolean
    }) => void
    const searchPassages = vi.fn(
      () =>
        new Promise<{ sources: { path: string; excerpt: string }[]; incomplete: boolean }>(
          (resolve) => {
            finish = resolve
          },
        ),
    )
    const generated: string[] = []
    const controller = createNoteAgentController(
      () => ({ start: () => ({ cancel() {} }), dispose() {} }),
      () => '',
      (prompt, emit) => {
        generated.push(prompt)
        emit({ kind: 'complete', text: 'answer', requestId: 'request' })
        return { cancel() {} }
      },
    )
    controller.askAboutVault('Where is the plan?', { searchPassages })
    controller.dismiss()
    finish({ sources: [{ path: 'Projects/Plan.md', excerpt: 'Plan text' }], incomplete: true })
    await Promise.resolve()
    expect(generated).toEqual([])
    expect(controller.getState()).toMatchObject({ phase: 'idle' })
  })

  it('scopes read and search to captured selection with source references', async () => {
    const f = fixture()
    f.controller.open(
      'note.md',
      f.draft,
      { body: 'first passage second', location: 6, length: 7 },
      () => true,
    )
    f.controller.ask('Explain this')
    expect(await f.runs[0]!.tool({ kind: 'read' })).toContain('passage')
    expect(await f.runs[0]!.tool({ kind: 'read' })).not.toContain('first')
    expect(await f.runs[0]!.tool({ kind: 'search', query: 'pass' })).toContain(
      'note.md#character-0',
    )
    f.runs[0]!.event({ kind: 'complete', text: 'Explained' })
    expect(f.states.at(-1)).toMatchObject({
      phase: 'complete',
      text: 'Explained',
      source: 'note.md',
    })
    await expect(f.runs[0]!.tool({ kind: 'read' })).rejects.toThrow()
  })

  it('requires explicit one-use approval and saves an edit only while its capture is current', async () => {
    const f = fixture()
    f.controller.open(
      'note.md',
      f.draft,
      { body: 'first passage second', location: 6, length: 7 },
      () => true,
    )
    f.controller.improve()
    await f.runs[0]!.tool({ kind: 'propose', replacement: 'better' })
    expect(f.change).not.toHaveBeenCalled()
    f.runs[0]!.event({ kind: 'complete', text: 'Proposed' })
    await f.controller.approve()
    expect(f.change).toHaveBeenCalledWith('first better second')
    await f.controller.approve()
    expect(f.change).toHaveBeenCalledTimes(1)
  })

  it('rejects stale approvals and fences late stream events', async () => {
    let current = true
    const f = fixture()
    f.controller.open('note.md', f.draft, undefined, () => current)
    f.controller.improve()
    await f.runs[0]!.tool({ kind: 'propose', replacement: 'rewritten' })
    f.runs[0]!.event({ kind: 'complete', text: 'Ready' })
    current = false
    await f.controller.approve()
    expect(f.change).not.toHaveBeenCalled()
    f.controller.dismiss()
    f.runs[0]!.event({ kind: 'snapshot', text: 'late' })
    expect(f.change).not.toHaveBeenCalled()
  })

  it('keeps follow-ups in one context and revokes tools when the draft changes', async () => {
    const f = fixture()
    const answers: string[] = []
    const controller = createNoteAgentController(() => {
      const history: string[] = []
      return {
        start(prompt, _tool, emit) {
          history.push(prompt.split('\n')[0]!)
          emit({ kind: 'complete', text: history.join('/') })
          return { cancel() {} }
        },
        dispose() {
          history.length = 0
        },
      }
    })
    controller.subscribe((state) => {
      if (state.phase === 'complete') answers.push(state.text)
    })
    controller.open('note.md', f.draft, undefined, () => true)
    controller.ask('first')
    controller.ask('next')
    f.change('new body')
    controller.open('note.md', f.draft, undefined, () => true)
    controller.ask('fresh')
    expect(answers).toEqual(['first', 'first/next', 'fresh'])
    f.controller.open('note.md', f.draft, undefined, () => true)
    f.controller.improve()
    f.change('typed')
    await expect(f.runs[0]!.tool({ kind: 'read' })).rejects.toThrow()
    f.runs[0]!.event({ kind: 'complete', text: 'late' })
    expect(f.states.at(-1)?.phase).toBe('idle')
  })

  it('does not re-open a dismissed panel when approval finishes', async () => {
    const f = fixture()
    f.controller.open('note.md', f.draft, undefined, () => true)
    f.controller.improve()
    await expect(
      f.runs[0]!.tool({ kind: 'propose', replacement: f.draft.getState().currentLFBody }),
    ).rejects.toThrow()
    await f.runs[0]!.tool({ kind: 'propose', replacement: 'new' })
    expect(f.states.at(-1)?.phase).toBe('running')
    f.runs[0]!.event({ kind: 'complete', text: 'ready' })
    const saving = f.controller.approve()
    f.controller.dismiss()
    await saving
    expect(f.states.at(-1)?.phase).toBe('idle')
  })

  it('rejects unsafe note paths and invalid selections', () => {
    const f = fixture()
    f.controller.open('.holi/private.md', f.draft, undefined, () => true)
    expect(() => f.controller.ask('question')).not.toThrow()
    expect(f.runs).toHaveLength(0)
    f.controller.open('note.md', f.draft, { body: 'other', location: 0, length: 1 }, () => true)
    f.controller.improve()
    expect(f.runs).toHaveLength(0)
  })
})

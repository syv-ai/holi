import { describe, expect, it, vi } from 'vitest'
import { createNotesSearch, type NotesSearchState } from '../app/notes-search'
import type { NotesBrowser } from '../app/notes-browser'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const result = { paths: ['note.md'] as NotesSearchState['paths'], unreadableCount: 0 }

describe('notes search controller', () => {
  it('publishes the latest query, suppresses stale work, and retries errors explicitly', async () => {
    const first = deferred<typeof result>()
    const second = deferred<typeof result>()
    const search = vi
      .fn<NotesBrowser['search']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockRejectedValueOnce(new Error('enumeration'))
      .mockResolvedValueOnce(result)
    const states: NotesSearchState[] = []
    const controller = createNotesSearch({ search }, (state) => states.push(state))
    const old = controller.setQuery('old')
    const latest = controller.setQuery('new')
    first.resolve(result)
    await old
    second.resolve(result)
    await latest
    expect(states.at(-1)).toMatchObject({ query: 'new', phase: 'ready', paths: ['note.md'] })
    await controller.setQuery('broken')
    expect(states.at(-1)?.phase).toBe('error')
    await controller.retry()
    expect(states.at(-1)?.phase).toBe('ready')
    await controller.setQuery('   ')
    expect(states.at(-1)).toMatchObject({ phase: 'browsing', paths: [] })
  })

  it('interrupts scans on suspension, resumes them, preserves completed results, and disposes publication', async () => {
    const pending = deferred<typeof result>()
    const signals: Array<{ readonly aborted: boolean }> = []
    const search: NotesBrowser['search'] = (_query, signal) => {
      if (signal) signals.push(signal)
      return signals.length === 1 ? pending.promise : Promise.resolve(result)
    }
    const states: NotesSearchState[] = []
    const controller = createNotesSearch({ search }, (state) => states.push(state))
    const request = controller.setQuery('note')
    await controller.setActive(false)
    pending.resolve(result)
    await request
    expect(states.at(-1)?.phase).toBe('browsing')
    await controller.setActive(true)
    expect(states.at(-1)).toMatchObject({ phase: 'ready', paths: ['note.md'] })
    await controller.setActive(false)
    await controller.setActive(true)
    expect(states.at(-1)?.phase).toBe('ready')
    controller.dispose()
    const count = states.length
    await controller.setQuery('ignored')
    expect(states).toHaveLength(count)
  })
})

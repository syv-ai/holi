import type { VaultRelPath } from '@holi/shared/mobile-path-safety'
import type { NotesBrowser } from './notes-browser'

export type NotesSearchState = {
  query: string
  phase: 'browsing' | 'loading' | 'ready' | 'incomplete' | 'error'
  paths: readonly VaultRelPath[]
  unreadableCount: number
}

export function createNotesSearch(
  browser: Pick<NotesBrowser, 'search'>,
  publish: (state: NotesSearchState) => void,
) {
  let state: NotesSearchState = {
    query: '',
    phase: 'browsing',
    paths: [],
    unreadableCount: 0,
  }
  let generation = 0
  let active = true
  let disposed = false
  let interrupted = false
  publish(state)
  const emit = (next: NotesSearchState) => {
    state = next
    if (!disposed) publish(state)
  }
  const run = async (retry = false): Promise<void> => {
    if (disposed || !active) return
    const query = state.query.trim()
    if (!query) {
      generation++
      interrupted = false
      emit({ query: state.query, phase: 'browsing', paths: [], unreadableCount: 0 })
      return
    }
    if (state.phase === 'error' && !retry) return
    const request = ++generation
    let cancelled = false
    const signal = Object.defineProperty({}, 'aborted', {
      get: () => cancelled || disposed || !active || request !== generation,
    }) as { readonly aborted: boolean }
    emit({ ...state, phase: 'loading' })
    try {
      const result = await browser.search(query, signal)
      if (request !== generation || disposed || !active) return
      interrupted = false
      emit({
        query: state.query,
        phase: result.unreadableCount ? 'incomplete' : 'ready',
        paths: result.paths,
        unreadableCount: result.unreadableCount,
      })
    } catch {
      if (request !== generation || disposed) return
      if (!active) {
        interrupted = true
        return
      }
      emit({ ...state, phase: 'error' })
    } finally {
      cancelled = true
    }
  }
  return {
    setQuery(query: string) {
      generation++
      interrupted = false
      state = {
        ...state,
        query,
        phase: query.trim() ? 'loading' : 'browsing',
        paths: [],
        unreadableCount: 0,
      }
      if (!query.trim()) {
        emit(state)
        return Promise.resolve()
      }
      return run()
    },
    retry() {
      return run(true)
    },
    async setActive(value: boolean) {
      if (disposed || active === value) return
      active = value
      if (!active) {
        if (state.phase === 'loading') {
          generation++
          interrupted = true
          emit({ ...state, phase: 'browsing' })
        }
        return
      }
      if (interrupted) await run()
    },
    dispose() {
      disposed = true
      generation++
    },
  }
}

import type { NoteAgentEvent, NoteAgentSession, NoteTool } from './note-agent'
import type { NoteDraftHandle, NoteDraftState } from './note-drafts'
import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isSecretPath,
  vaultRelPath,
} from '@holi/shared/mobile-path-safety'

type Selection = { body: string; location: number; length: number }
type State = {
  phase: 'idle' | 'ready' | 'running' | 'complete' | 'review' | 'saving' | 'error'
  text: string
  source?: string
  original?: string
  replacement?: string
}
type Context = {
  path: string
  draft: NoteDraftHandle
  isCurrent(): boolean
  body: string
  savedSource: string
  scope: string
  selection?: Selection
}
type Run = Context & { cancel(): void; terminal: boolean }
const initial: State = { phase: 'idle', text: '' }

export function createNoteAgentController(
  createSession: () => NoteAgentSession,
  availability: () => string = () => '',
) {
  let state = initial
  let context: Context | undefined
  let run: Run | undefined
  let unsubscribe: (() => void) | undefined
  let proposal: { original: string; replacement: string } | undefined
  let session: NoteAgentSession | undefined
  const listeners = new Set<(state: State) => void>()
  const publish = (next: State) => {
    state = next
    for (const listener of [...listeners]) listener(state)
  }
  const current = (value: Context) => {
    try {
      const draft = value.draft.getState()
      return (
        value.isCurrent() &&
        usable(draft) &&
        draft.currentLFBody === value.body &&
        draft.savedSource === value.savedSource
      )
    } catch {
      return false
    }
  }
  const stop = (reset = true) => {
    const active = run
    run = undefined
    unsubscribe?.()
    unsubscribe = undefined
    proposal = undefined
    if (active) active.cancel()
    session?.dispose()
    session = undefined
    if (reset) publish(initial)
  }
  const tool = async (input: NoteTool, active: Run) => {
    if (run !== active || !current(active)) throw new Error('Note context changed')
    if (input.kind === 'read') return `Source: ${active.path}\n${active.scope}`
    if (input.kind === 'search') {
      if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 200)
        throw new Error('Invalid search')
      const found = active.scope.toLocaleLowerCase().indexOf(input.query.toLocaleLowerCase())
      return found < 0
        ? 'No match in the current note context.'
        : `Source: ${active.path}#character-${found}\n${active.scope.slice(Math.max(0, found - 80), found + input.query.length + 80)}`
    }
    if (
      typeof input.replacement !== 'string' ||
      !input.replacement.trim() ||
      input.replacement.includes('\0') ||
      input.replacement.includes('\r')
    )
      throw new Error('Invalid proposed edit')
    if (proposal) throw new Error('Only one proposed edit is allowed')
    const original = active.scope
    proposal = { original, replacement: input.replacement }
    return 'Proposed edit awaiting explicit user approval.'
  }
  const start = (prompt: string, improve: boolean) => {
    const captured = context
    if (!captured || !current(captured)) {
      stop()
      publish({ phase: 'error', text: 'Note context is no longer current.' })
      return
    }
    if (state.phase === 'saving' || state.phase === 'review') return
    if (run) {
      run.cancel()
      run = undefined
      session = undefined
      try {
        session = createSession()
      } catch {
        publish({ phase: 'error', text: 'On-device model unavailable.' })
        return
      }
      unsubscribe?.()
      unsubscribe = undefined
    }
    let activeSession: NoteAgentSession
    try {
      if (!session) session = createSession()
      activeSession = session
    } catch {
      publish({ phase: 'error', text: 'On-device model unavailable.' })
      return
    }
    const active: Run = { ...captured, cancel: () => {}, terminal: false }
    run = active
    try {
      unsubscribe = active.draft.subscribe((next) => {
        if (
          run === active &&
          (!usable(next) ||
            next.currentLFBody !== active.body ||
            next.savedSource !== active.savedSource ||
            !active.isCurrent())
        )
          stop()
      })
      const instruction = improve
        ? `Improve only the supplied note context. Use the propose tool with a complete replacement for that context. Do not write files.\n\n${active.scope}`
        : `${prompt}\n\nUse only read/search tools for factual context. Cite sources by their supplied references. Do not propose edits unless asked.\n\n${active.scope}`
      publish({ phase: 'running', text: '' })
      const request = activeSession.start(
        instruction,
        (input) => tool(input, active),
        (event: NoteAgentEvent) => {
          if (run !== active || active.terminal || !current(active)) return
          if (event.kind === 'snapshot') publish({ phase: 'running', text: event.text })
          else if (event.kind === 'complete') {
            active.terminal = true
            publish(
              proposal
                ? { phase: 'review', text: event.text, source: active.path, ...proposal }
                : {
                    phase: 'complete',
                    text: `${event.text}\n\nSource: ${active.path}\n${active.scope}`,
                  },
            )
          } else {
            active.terminal = true
            publish({ phase: 'error', text: 'On-device request failed.' })
          }
        },
      )
      active.cancel = () => request.cancel()
    } catch {
      stop(false)
      publish({ phase: 'error', text: 'On-device request failed.' })
    }
  }
  return {
    subscribe(listener: (state: State) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    open(
      path: string,
      draft: NoteDraftHandle,
      selection: Selection | undefined,
      isCurrent: () => boolean,
    ) {
      context = undefined
      stop()
      try {
        const normalized = vaultRelPath(path)
        if (
          !normalized.toLowerCase().endsWith('.md') ||
          normalized.split('/').some((part) => part.startsWith('.')) ||
          isLocalOnlyPath(normalized) ||
          isSecretPath(normalized) ||
          isInIgnoredDir(normalized)
        )
          throw new Error('Not a public note')
        const snapshot = draft.getState()
        if (!usable(snapshot) || !isCurrent()) throw new Error('Note unavailable')
        let scope = snapshot.currentLFBody
        if (selection) {
          if (
            selection.body !== snapshot.currentLFBody ||
            !Number.isSafeInteger(selection.location) ||
            !Number.isSafeInteger(selection.length) ||
            selection.location < 0 ||
            selection.length <= 0 ||
            selection.location + selection.length > selection.body.length
          )
            throw new Error('Invalid selection')
          scope = selection.body.slice(selection.location, selection.location + selection.length)
        }
        if (!scope.trim()) throw new Error('Empty note context')
        context = {
          path: normalized,
          draft,
          isCurrent,
          body: snapshot.currentLFBody,
          savedSource: snapshot.savedSource,
          scope,
          selection,
        }
        const reason = availability()
        publish(reason ? { phase: 'error', text: reason } : { phase: 'ready', text: '' })
        if (reason) context = undefined
      } catch {
        context = undefined
        publish({ phase: 'error', text: 'Open a current public note.' })
      }
    },
    ask(prompt: string) {
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) {
        publish({ phase: 'error', text: 'Enter a short question.' })
        return
      }
      start(prompt, false)
    },
    improve() {
      start('Propose an improved version.', true)
    },
    async approve() {
      const captured = context
      const proposed = proposal
      if (
        !captured ||
        !proposed ||
        state.phase !== 'review' ||
        !current(captured) ||
        captured.scope !== proposed.original ||
        !captured.draft.approveIfCurrent
      ) {
        stop()
        publish({ phase: 'error', text: 'The note changed; reopen before approving.' })
        return
      }
      const nextBody = captured.selection
        ? captured.body.slice(0, captured.selection.location) +
          proposed.replacement +
          captured.body.slice(captured.selection.location + captured.selection.length)
        : proposed.replacement
      proposal = undefined
      unsubscribe?.()
      unsubscribe = undefined
      publish({ phase: 'saving', text: '' })
      try {
        if (
          !current(captured) ||
          !(await captured.draft.approveIfCurrent(
            captured.body,
            captured.savedSource,
            nextBody,
            () => context === captured && current(captured),
          ))
        )
          throw new Error('Stale note')
        context = undefined
        run = undefined
        session?.dispose()
        session = undefined
        publish({ phase: 'complete', text: 'Edit saved locally.' })
      } catch {
        publish({ phase: 'error', text: 'The edit could not be saved.' })
      }
    },
    dismiss() {
      context = undefined
      stop()
    },
  }
}
function usable(state: NoteDraftState) {
  return state.editable && !state.error && !state.relocationPending
}

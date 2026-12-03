/**
 * The Agents mode's shared seams (docs/features/sidebar.md): what is selected
 * in it, and what plugins other than its provider add to it. Core holds both
 * so the provider and the plugins adding to it never import each other.
 */
import { atom } from 'jotai'
import { toast } from 'sonner'
import type {
  AgentsSlot,
  ContextFile,
  ConversationStart,
  DocumentSessionSlot,
} from '@/state/plugin-types'
import { runningPluginsAtom } from './plugins'
import { withSavedBuffers } from '@/lib/buffer-registry'
import { activeRemoteAtom } from './vaults'
import { captureDocumentSessionAtom } from './shell-tabs'
import { navigationEpochAtom } from './navigation'
import type { AskResult } from './plugin-types'

/** What the Agents mode shows: a row of `owner`'s (a plugin id), by its own
 *  id. Null shows the provider's default. */
export interface AgentsSelection {
  owner: string
  id: string
}

export const agentsSelectionAtom = atom<AgentsSelection | null>(null)

/** The running plugins' additions, each with its plugin's id, by `order`
 *  (then list order). */
export const documentSessionAvailableAtom = atom((get) =>
  get(runningPluginsAtom).some(
    (plugin) => plugin.documentSession !== undefined && get(plugin.documentSession.available),
  ),
)

interface CleanupWarning {
  remote: string
  path: string
  id?: string
  message: string
  cleanup?: NonNullable<DocumentSessionSlot['cleanup']>
  pending: boolean
  token: object
}

const cleanupWarningsAtom = atom(new Map<string, CleanupWarning>())
const cleanupKey = (remote: string, path: string) => JSON.stringify([remote, path])

export const documentSessionCleanupAtom = atom((get) => {
  const remote = get(activeRemoteAtom)
  const warnings = get(cleanupWarningsAtom)
  return (path: string) => {
    const warning = warnings.get(cleanupKey(remote ?? '', path))
    return warning
      ? {
          message: warning.message,
          sessionId: warning.id,
          cleanupUnconfirmed: true as const,
          pending: warning.pending,
          canRetry: warning.cleanup !== undefined && warning.id !== undefined && !warning.pending,
        }
      : null
  }
})

export const retryDocumentSessionCleanupAtom = atom(
  null,
  async (get, set, args: { path: string }): Promise<AskResult> => {
    const remote = get(activeRemoteAtom)
    const key = cleanupKey(remote ?? '', args.path)
    const warning = get(cleanupWarningsAtom).get(key)
    if (!warning) return { ok: true }
    if (warning.pending) return { ok: false, message: warning.message }
    if (!warning.cleanup || warning.id === undefined) return { ok: false, message: warning.message }
    const token = warning.token
    set(cleanupWarningsAtom, (current) => new Map(current).set(key, { ...warning, pending: true }))
    let result: AskResult
    try {
      result = await set(warning.cleanup, { remote: warning.remote, id: warning.id })
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    const current = get(cleanupWarningsAtom).get(key)
    if (current?.token === token) {
      const next = new Map(get(cleanupWarningsAtom))
      if (result.ok) next.delete(key)
      else next.set(key, { ...current, message: result.message, pending: false })
      set(cleanupWarningsAtom, next)
    }
    return result
  },
)

export const confirmDocumentSessionCleanupAtom = atom(
  null,
  (get, set, args: { remote: string; id: string }) => {
    const next = new Map(get(cleanupWarningsAtom))
    for (const [key, warning] of next) {
      if (warning.remote === args.remote && warning.id === args.id) next.delete(key)
    }
    set(cleanupWarningsAtom, next)
  },
)

export const startDocumentSessionAtom = atom(
  null,
  async (get, set, args: { path: string }): Promise<AskResult> => {
    const target = get(captureDocumentSessionAtom)(args.path)
    if (!target) return { ok: false, message: 'This document is no longer open.' }
    const warningKey = cleanupKey(target.remote, args.path)
    const unresolved = get(cleanupWarningsAtom).get(warningKey)
    if (unresolved)
      return {
        ok: false,
        message: unresolved.message,
        cleanupUnconfirmed: true,
        sessionId: unresolved.id,
      }
    const navigationEpoch = get(navigationEpochAtom)
    try {
      let result: AskResult = {
        ok: false,
        message: 'The document changed before the session started.',
      }
      await withSavedBuffers(async () => {
        if (
          get(activeRemoteAtom) !== target.remote ||
          get(navigationEpochAtom) !== navigationEpoch ||
          get(captureDocumentSessionAtom)(args.path)?.navigationEpoch !== target.navigationEpoch
        )
          return
        const slot = get(runningPluginsAtom).find(
          (plugin) => plugin.documentSession,
        )?.documentSession
        if (!slot || !get(slot.available)) {
          result = { ok: false, message: 'No available agent can start a document session.' }
          return
        }
        result = await set(slot.start, { path: args.path })
        if (!result.ok && result.cleanupUnconfirmed) {
          const warning: CleanupWarning = {
            remote: target.remote,
            path: args.path,
            id: result.sessionId,
            message: result.message,
            cleanup: slot.cleanup,
            pending: false,
            token: {},
          }
          set(cleanupWarningsAtom, (current) => new Map(current).set(warningKey, warning))
          toast.error(
            `Couldn’t confirm stopping session ${result.sessionId ?? '(unknown)'} for ${args.path}. Resolve its cleanup before starting another session.`,
          )
        }
      })
      return result
    } catch (error) {
      return {
        ok: false,
        message: `Could not start a document session: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },
)

export const agentsSlotsAtom = atom((get): readonly (AgentsSlot & { plugin: string })[] =>
  get(runningPluginsAtom)
    .flatMap((p) => (p.agentsSlot === undefined ? [] : [{ ...p.agentsSlot, plugin: p.info.id }]))
    .map((slot, i) => ({ slot, i }))
    .sort((a, b) => (a.slot.order ?? 200) - (b.slot.order ?? 200) || a.i - b.i)
    .map(({ slot }) => slot),
)

/** Whether a running slot can start a conversation (`AgentsSlot.start`). */
export const canStartConversationAtom = atom((get) =>
  get(agentsSlotsAtom).some((slot) => slot.start !== undefined),
)

/** Start a conversation with `text` as its first message, through the first
 *  slot that can; its selection opens the tab. Given as a `ConversationStart`,
 *  it can carry context (an app) and open beside what is in front. */
export const startConversationAtom = atom(
  null,
  (
    get,
    set,
    start: string | ConversationStart,
  ): Promise<{ ok: true } | { ok: false; message: string }> => {
    const slot = get(agentsSlotsAtom).find((s) => s.start !== undefined)?.start
    return slot === undefined
      ? Promise.resolve({ ok: false, message: 'No agent is running in this vault.' })
      : set(slot, typeof start === 'string' ? { text: start } : start)
  },
)

/** The file tree's, a document's and a tab's menu item for
 *  `startSessionWithFilesAtom`, for `count` files. */
export function startSessionLabel(count: number): string {
  return count > 1 ? 'Start session with these files' : 'Start session with this context'
}

/** A new session, in a tab that comes forward, that starts with `files` as
 *  its context and asks the person what to do with them: no further click.
 *  A failure says so in a toast. */
export const startSessionWithFilesAtom = atom(
  null,
  async (get, set, files: readonly ContextFile[]): Promise<void> => {
    if (files.length === 0) return
    const remote = get(activeRemoteAtom)
    try {
      await withSavedBuffers(async () => {
        // A vault switch can happen while flushing. Never route the captured
        // file paths through the newly active vault's agent.
        if (get(activeRemoteAtom) !== remote) return
        try {
          const res = await set(startConversationAtom, {
            text: '',
            context: [{ kind: 'files', files }],
          })
          if (!res.ok) toast.error(`Couldn’t start the session. ${res.message}`)
        } catch (error) {
          toast.error(
            `Couldn’t start the session. ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      })
    } catch {
      toast.error('Couldn’t start the session. Your edits could not be saved.')
    }
  },
)

/** Start a session through the Agents mode's `newSession`. False when the
 *  mode has none, for the caller to open the mode's home instead. */
export const newAgentSessionAtom = atom(null, (get, set, beside?: boolean): boolean => {
  const start = get(runningPluginsAtom).find((p) => p.agentsMode !== undefined)?.agentsMode
    ?.newSession
  if (start === undefined) return false
  void set(start, beside)
  return true
})

/** Show the Agents mode's sessions overview (`overview`, ⌘J). False when the
 *  mode has none. */
export const showAgentsOverviewAtom = atom(null, (get, set): boolean => {
  const show = get(runningPluginsAtom).find((p) => p.agentsMode !== undefined)?.agentsMode?.overview
  if (show === undefined) return false
  set(show)
  return true
})

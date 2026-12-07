/**
 * What you *do* to the vault's assistant: open the agents list, open a
 * session, start one, send one an ask, stop, restart or copy it.
 *
 * Separate from `state/agent.ts` (what the assistant *is*) because these need
 * the terminal geometry and the workspace, and a third module keeps
 * `agent.ts` free of both.
 *
 * **Every window lands through one of the landing helpers**: its tab comes
 * forward and its terminal takes the keyboard.
 */
import { atom, type Getter, type Setter } from 'jotai'
import { agentCap } from '../agent-cap'
import { focusSessionTerminal } from '../lib/session-terminals'
import {
  AGENT_SURFACE,
  agentGeometryAtom,
  agentSessionsAtom,
  agentTerminalsAtom,
  sessionTitled,
  type AgentTarget,
} from './sessions'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  appModeAtom,
  openSurfaceAtom,
  openDocumentRequestAtom,
} from '@/plugin-api'
import { newSessionProviderAtom } from './providers'
import { agentsViewAtom, viewTerminalsAtom } from './agents-view'

/** What an action answers: done, or why not, in words the caller can print. */
export type AgentResult =
  { ok: true } | { ok: false; message: string; cleanupUnconfirmed?: true; sessionId?: string }

/** Show a terminal's tab and give it the keyboard. A miss on the focus is
 *  fine: a terminal not built yet focuses itself when it is. */
function land(set: Setter, terminalId: string): void {
  // Deduped by id: two views over one PTY would both be attached to it.
  set(openSurfaceAtom, AGENT_SURFACE, terminalId)
  focusSessionTerminal(terminalId)
}

/** Land session-owned PTYs on the shell's canonical session tab. A surface
 *  tab would mount a second xterm for the same terminal and replace its output
 *  registry handle while the retained session tab was parked. */
function canonicalTerminalFor(get: Getter, sessionId: string): string | null {
  const terminalId = get(viewTerminalsAtom)[sessionId]
  if (terminalId === undefined) return null
  const terminal = get(agentTerminalsAtom).find((candidate) => candidate.id === terminalId)
  if (terminal === undefined) return null
  const titled = sessionTitled(terminal, get(agentSessionsAtom))
  if (titled !== null) return titled.id === sessionId ? terminalId : null
  return terminal.launchedFor === sessionId ? terminalId : null
}

function landSession(get: Getter, set: Setter, sessionId: string, terminalId: string): void {
  const canonical = canonicalTerminalFor(get, sessionId)
  const canonicalTerminal = canonical ?? terminalId
  if (canonical === null) {
    set(viewTerminalsAtom, (terminals) => ({ ...terminals, [sessionId]: canonicalTerminal }))
  }
  set(appModeAtom, 'agents')
  set(agentsViewAtom, { kind: 'session', id: sessionId })
  focusSessionTerminal(canonicalTerminal)
}

const geometry = (get: Getter) => get(agentGeometryAtom)

const NO_VAULT = { ok: false as const, message: 'No vault is open.' }

/** Run `call` against the open vault, or answer that there is none. */
function inVault<R>(
  get: Getter,
  call: (remote: string) => Promise<R>,
): Promise<R | typeof NO_VAULT> {
  const remote = get(activeRemoteAtom)
  return remote === null ? Promise.resolve(NO_VAULT) : call(remote)
}

/**
 * Open overview, in an agent tab's bar: a **new** agents list every time. The
 * tab it sits in may itself be the list Holi opened, since `←` and Enter move
 * a terminal between the list and a session, so reusing one would only ever
 * bring you back to where you are.
 */
export const openOverviewAtom = atom(null, async (get, set): Promise<AgentResult> => {
  const res = await inVault(get, (remote) => agentCap.open(remote, geometry(get)))
  if (!res.ok) return res
  land(set, res.terminalId)
  return { ok: true }
})

/**
 * A conversation in a terminal of its own, by Claude Code's id for it:
 * `claude --resume <id> --fork-session`, a copy, so it never fights the
 * session's own process for the conversation.
 */
export const openConversationTerminalAtom = atom(
  null,
  async (get, set, conversationId: string): Promise<AgentResult> => {
    const res = await inVault(get, (remote) =>
      agentCap.open(remote, { fork: conversationId, ...geometry(get) }),
    )
    if (!res.ok) return res
    land(set, res.terminalId)
    return { ok: true }
  },
)

/**
 * One session, from a sidebar row, an orb or the inbox: a window whose title
 * names it (any tab, the list's included, may have attached it since), else the
 * window Holi opened for it, else a new `claude attach` window. An unnamed
 * session has only a generic title, so it can land in a second window; two
 * windows on one session only mirror each other, never wrong, just more.
 */
const openSessionRequestAtom = atom(0)

export const openSessionAtom = atom(null, async (get, set, id: string): Promise<AgentResult> => {
  // A later open owns the landing, even when it reuses a terminal immediately.
  // The active-vault revision also catches A→B→A while an attach is pending.
  const request = get(openSessionRequestAtom) + 1
  set(openSessionRequestAtom, request)
  const remote = get(activeRemoteAtom)
  const vaultRevision = get(activeRemoteRevisionValueAtom)
  const documentRequest = get(openDocumentRequestAtom)?.seq ?? 0
  const isCurrent = () =>
    get(openSessionRequestAtom) === request &&
    (get(openDocumentRequestAtom)?.seq ?? 0) === documentRequest &&
    get(activeRemoteAtom) === remote &&
    get(activeRemoteRevisionValueAtom) === vaultRevision

  const terminals = get(agentTerminalsAtom)
  const sessions = get(agentSessionsAtom)
  const existing =
    terminals.find((t) => sessionTitled(t, sessions)?.id === id) ??
    terminals.find((t) => t.launchedFor === id && sessionTitled(t, sessions) === null)
  if (existing !== undefined) {
    landSession(get, set, id, existing.id)
    return { ok: true }
  }
  if (remote === null) return NO_VAULT
  let res: Awaited<ReturnType<typeof agentCap.open>>
  try {
    res = await agentCap.open(remote, { attach: id, ...geometry(get) })
  } catch (error) {
    if (!isCurrent()) return { ok: true }
    throw error
  }
  if (!isCurrent()) return { ok: true }
  if (!res.ok) return res
  landSession(get, set, id, res.terminalId)
  return { ok: true }
})

/**
 * A new background session and its window. With a `prompt` that prompt is its
 * first turn (reconcile, a stuck push); without one it waits for yours.
 */
export const startSessionAtom = atom(
  null,
  async (get, set, opts: { name?: string; prompt?: string } = {}): Promise<AgentResult> => {
    const remote = get(activeRemoteAtom)
    const revision = get(activeRemoteRevisionValueAtom)
    const res = await inVault(get, (origin) =>
      agentCap.start(origin, { ...opts, ...geometry(get) }),
    )
    if (!res.ok) return res
    if (
      remote === null ||
      get(activeRemoteAtom) !== remote ||
      get(activeRemoteRevisionValueAtom) !== revision
    ) {
      try {
        const stopped = await agentCap.stop(remote!, { id: res.sessionId })
        if (!stopped.ok) {
          return {
            ok: false,
            message: `Cleanup unconfirmed: the vault changed and session ${res.sessionId} may still be running. ${stopped.message}`,
            cleanupUnconfirmed: true,
            sessionId: res.sessionId,
          }
        }
      } catch (error) {
        const detail = error instanceof Error ? ` ${error.message}` : ''
        return {
          ok: false,
          message: `Cleanup unconfirmed: the vault changed and session ${res.sessionId} may still be running.${detail}`,
          cleanupUnconfirmed: true,
          sessionId: res.sessionId,
        }
      }
      return { ok: false, message: 'The vault changed before the session opened.' }
    }
    landSession(get, set, res.sessionId, res.terminalId)
    return { ok: true }
  },
)

/**
 * A new session in the default agent whose first turn is `prompt`, left in
 * the background for a plugin that shows it in its own window (the agent
 * service's `begin`). The terminal the start opens is let go at once, as the
 * dock's new task does: the plugin's window opens its own.
 */
export const beginSessionAtom = atom(
  null,
  async (
    get,
    _set,
    args: { name?: string; prompt: string },
  ): Promise<{ ok: true; session: string } | { ok: false; message: string }> => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return NO_VAULT
    const res = await agentCap.start(remote, {
      provider: get(newSessionProviderAtom),
      prompt: args.prompt,
      ...(args.name === undefined ? {} : { name: args.name }),
      ...geometry(get),
    })
    if (!res.ok) return res
    void agentCap.detach(remote, { id: res.terminalId })
    return { ok: true, session: res.sessionId }
  },
)

/** A session's next turn, sent (the agent service's `message`). */
export const messageSessionAtom = atom(
  null,
  async (get, _set, args: { session: string; text: string }): Promise<AgentResult> => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return NO_VAULT
    try {
      await agentCap.message(remote, args)
      return { ok: true }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  },
)

/**
 * Send text to a session, live or new. It lands in the input box **unsent** and
 * that session's window comes forward.
 *
 * One rule for every sender: nothing Holi writes can append a submit to a
 * half-typed draft. A `'new'` target starts a session named from the ask's
 * first line.
 *
 * A `'new'` session runs the machine's default agent (`agentProvider`).
 *
 * A target that ended between being picked and being sent to is **refused**,
 * not silently dropped, so the caller can keep the text.
 */
export const sendToAgentAtom = atom(
  null,
  async (get, set, args: { text: string; target: AgentTarget }): Promise<AgentResult> => {
    const res = await inVault(get, (remote) =>
      agentCap.send(remote, {
        ...args,
        // A new session runs the machine's default agent.
        ...(args.target === 'new' ? { provider: get(newSessionProviderAtom) } : {}),
        ...geometry(get),
      }),
    )
    if (!res.ok) return res
    if (args.target === 'new') land(set, res.terminalId)
    else landSession(get, set, args.target, res.terminalId)
    return { ok: true }
  },
)

/** Stop a session: `claude stop`. Its conversation stays in the agents list,
 *  and any window on it closes. */
export const stopSessionAtom = atom(null, (get, _set, id: string) =>
  inVault(get, (remote) => agentCap.stop(remote, { id })),
)

/** A fresh process for the same conversation: `claude respawn`. It picks up
 *  changed settings and `AGENTS.md`. */
export const respawnSessionAtom = atom(null, (get, _set, id: string) =>
  inVault(get, (remote) => agentCap.respawn(remote, { id })),
)

/** Copy a session's conversation into a background session of its own, and
 *  open it. Main reads Claude Code's conversation id at the moment of the fork. */
export const duplicateSessionAtom = atom(
  null,
  async (get, set, id: string): Promise<AgentResult> => {
    const res = await inVault(get, (remote) => agentCap.duplicate(remote, { id, ...geometry(get) }))
    if (!res.ok) return res
    set(viewTerminalsAtom, (terminals) => ({ ...terminals, [res.sessionId]: res.terminalId }))
    set(appModeAtom, 'agents')
    set(agentsViewAtom, { kind: 'session', id: res.sessionId })
    focusSessionTerminal(res.terminalId)
    return { ok: true }
  },
)

import type { ActionResult } from './sessions'

export type AgentTabCloseTarget = { kind: 'session' | 'terminal'; id: string }

type AgentTabCloseDeps = {
  enabled(): boolean | Promise<boolean>
  terminals(): readonly { id: string; launchedFor?: string }[]
  sessions(): readonly { id: string }[]
  stop(id: string): Promise<ActionResult>
  detach(id: string): Promise<unknown>
}

export function createAgentTabClose(deps: AgentTabCloseDeps) {
  const stopping = new Map<string, Promise<ActionResult>>()

  const stopOnce = (id: string): Promise<ActionResult> => {
    let pending = stopping.get(id)
    if (!pending) {
      pending = deps.stop(id).finally(() => stopping.delete(id))
      stopping.set(id, pending)
    }
    return pending
  }

  return async (targets: readonly AgentTabCloseTarget[]): Promise<ActionResult> => {
    const terminals = new Map(deps.terminals().map((terminal) => [terminal.id, terminal]))
    const sessions = new Set(deps.sessions().map((session) => session.id))
    const terminalIds = new Set<string>()
    const sessionIds = new Set<string>()

    for (const target of targets) {
      if (target.kind === 'terminal') {
        const terminal = terminals.get(target.id)
        if (terminal) {
          terminalIds.add(target.id)
          if (terminal.launchedFor && sessions.has(terminal.launchedFor)) {
            sessionIds.add(terminal.launchedFor)
          }
        }
      } else if (sessions.has(target.id)) {
        sessionIds.add(target.id)
      }
    }

    if (await deps.enabled()) {
      for (const id of sessionIds) {
        if (!deps.sessions().some((session) => session.id === id)) continue
        const result = await stopOnce(id)
        if (!result.ok) return result
      }
    }

    await Promise.all([...terminalIds].map((id) => deps.detach(id)))
    return { ok: true }
  }
}

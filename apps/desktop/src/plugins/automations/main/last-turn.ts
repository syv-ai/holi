import type { LastTurn } from './scheduler'

interface TurnRecord {
  at: string
  sessionId?: string
  incoming?: { base: string; end: string; at: string }
}

export async function readLastTurn(
  call: (name: string, params: unknown) => Promise<unknown>,
  jobId: string,
): Promise<LastTurn | null> {
  const turns = (await call('agent.turns', {})) as TurnRecord[]
  const own = Array.isArray(turns) ? turns.filter((t) => t.sessionId === jobId) : []
  if (own[0] === undefined) return null
  const brought = new Map<string, number>()
  for (const { incoming } of [...own].reverse()) {
    if (incoming === undefined) continue
    const { base, end, at } = incoming
    const files = (await call('agent.turnFiles', { base, end })) as { path: string }[]
    for (const { path } of files) brought.set(path, Date.parse(at))
  }
  return { at: Date.parse(own[0].at), brought }
}

import { atom } from 'jotai'
import { toast } from 'sonner'
import { agentCap } from '../agent-cap'
import { activeRemoteAtom } from '@/plugin-api'

export interface Turn {
  base: string
  end: string
  at: string
  sessionId?: string
  overlapped?: boolean
}

export const rangeKey = (turn: Turn): string => `${turn.base}..${turn.end}`

export interface TurnFile {
  path: string
  added: number
  removed: number
  status: string
}

export interface TurnDiff {
  before: string
  after: string
}

export const turnReviewOpenAtom = atom(false)

export const latestTurnsAtom = atom<Record<string, Turn>>({})

export const turnCountsAtom = atom<Record<string, number>>({})

export const reviewTurnAtom = atom<Turn | null>(null)

export const turnFilesAtom = atom<TurnFile[]>([])
export const selectedTurnPathAtom = atom<string | null>(null)
export const turnDiffAtom = atom<TurnDiff | null>(null)

export const loadLatestTurnsAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const turns = await agentCap.turns(remote)
  const latest: Record<string, Turn> = {}
  for (const turn of turns) {
    if (turn.sessionId === undefined || turn.base === turn.end) continue
    latest[turn.sessionId] ??= turn
  }
  set(latestTurnsAtom, latest)
})

export const reviewSessionTurnAtom = atom(null, async (get, set, sessionId: string) => {
  await set(loadLatestTurnsAtom)
  const turn = get(latestTurnsAtom)[sessionId]
  if (turn === undefined) return false
  set(reviewTurnAtom, turn)
  set(turnReviewOpenAtom, true)
  return true
})

export const loadTurnCountAtom = atom(null, async (get, set, turn: Turn) => {
  const key = rangeKey(turn)
  const remote = get(activeRemoteAtom)
  if (remote === null || get(turnCountsAtom)[key] !== undefined) return
  try {
    const files = await agentCap.turnFiles(remote, { base: turn.base, end: turn.end })
    if (get(activeRemoteAtom) === remote)
      set(turnCountsAtom, (counts) => ({ ...counts, [key]: files.length }))
  } catch (error) {
    if (get(activeRemoteAtom) === remote) {
      toast.error('Could not load turn changes', {
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }
})

export const loadTurnFilesAtom = atom(null, async (get, set) => {
  const turn = get(reviewTurnAtom)
  const remote = get(activeRemoteAtom)
  if (turn === null || remote === null) return
  try {
    const files = await agentCap.turnFiles(remote, { base: turn.base, end: turn.end })
    if (get(reviewTurnAtom) === turn && get(activeRemoteAtom) === remote) set(turnFilesAtom, files)
  } catch (error) {
    if (get(reviewTurnAtom) === turn && get(activeRemoteAtom) === remote) {
      set(turnFilesAtom, [])
      toast.error('Could not load turn changes', {
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }
})

export const loadTurnDiffAtom = atom(null, async (get, set, path: string) => {
  const turn = get(reviewTurnAtom)
  const remote = get(activeRemoteAtom)
  if (turn === null || remote === null) return
  set(selectedTurnPathAtom, path)
  set(turnDiffAtom, null)
  try {
    const diff = await agentCap.turnDiff(remote, { base: turn.base, end: turn.end, path })
    if (
      get(selectedTurnPathAtom) === path &&
      get(reviewTurnAtom) === turn &&
      get(activeRemoteAtom) === remote
    )
      set(turnDiffAtom, diff)
  } catch (error) {
    if (
      get(selectedTurnPathAtom) === path &&
      get(reviewTurnAtom) === turn &&
      get(activeRemoteAtom) === remote
    ) {
      set(selectedTurnPathAtom, null)
      toast.error('Could not load turn change', {
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }
})

export const revertFileAtom = atom(
  null,
  async (get, set, { path, text, base }: { path: string; text: string; base: string }) => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return
    await agentCap.revert(remote, { path, text, base })
    await set(loadTurnFilesAtom)
  },
)

export const resetTurnReviewAtom = atom(null, (_get, set) => {
  set(latestTurnsAtom, {})
  set(turnCountsAtom, {})
  set(reviewTurnAtom, null)
  set(turnFilesAtom, [])
  set(selectedTurnPathAtom, null)
  set(turnDiffAtom, null)
})

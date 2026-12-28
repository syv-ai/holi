import { atom } from 'jotai'
import { agentCap } from '../agent-cap'
import { activeRemoteAtom, toast } from '@/plugin-api'

export interface Turn {
  base: string
  end: string
  at: string
  sessionId?: string
  overlapped?: boolean
  logicalTurnId?: string
  incoming?: { base: string; end: string; at: string }
  parts?: Turn[]
}

export const rangeKey = (turn: Turn): string => `${turn.base}..${turn.end}`

export interface TurnFile {
  path: string
  added: number
  removed: number
  status: string
  part?: number
}

type TurnDiff = Awaited<ReturnType<typeof agentCap.turnDiff>>

export const turnReviewOpenAtom = atom(false)

export const latestTurnsAtom = atom<Record<string, Turn>>({})

export const turnCountsAtom = atom<Record<string, number>>({})

const currentTurnAtom = atom<Turn | null>(null)
export const reviewTurnAtom = atom(
  (get) => get(currentTurnAtom),
  (get, set, turn: Turn | null) => {
    if (get(currentTurnAtom) === turn) return
    set(currentTurnAtom, turn)
    set(selectedTurnPartAtom, undefined)
    set(turnFilesAtom, [])
    set(selectedTurnPathAtom, null)
    set(turnDiffAtom, null)
  },
)

export const turnFilesAtom = atom<TurnFile[]>([])
export const selectedTurnPartAtom = atom<number | undefined>(undefined)
export const selectedTurnPathAtom = atom<string | null>(null)
export const turnDiffAtom = atom<TurnDiff | null>(null)

function legacyParts(turn: Turn, turns: Turn[]): Turn[] {
  const parts = [turn]
  let incoming = turn.incoming
  while (incoming !== undefined) {
    const prior = turns.find(
      (candidate) =>
        candidate.sessionId === turn.sessionId &&
        candidate.logicalTurnId === undefined &&
        candidate.end === incoming?.base &&
        candidate.at === incoming.at &&
        !parts.includes(candidate),
    )
    if (prior === undefined) break
    parts.unshift(prior)
    incoming = prior.incoming
  }
  return parts
}

export const loadLatestTurnsAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const turns = await agentCap.turns(remote)
  if (get(activeRemoteAtom) !== remote) return
  const latest: Record<string, Turn> = {}
  for (const turn of turns) {
    if (turn.sessionId === undefined || turn.base === turn.end) continue
    const group = turn.logicalTurnId
      ? turns
          .filter(
            (part) =>
              part.sessionId === turn.sessionId && part.logicalTurnId === turn.logicalTurnId,
          )
          .reverse()
      : legacyParts(turn, turns)
    const parts = group.filter((part) => part.base !== part.end)
    const combined =
      parts.length > 1
        ? {
            ...turn,
            base: parts[0]!.base,
            parts,
            overlapped: parts.some((part) => part.overlapped),
          }
        : turn
    latest[turn.sessionId] ??= combined
  }
  set(latestTurnsAtom, latest)
})

export const reviewSessionTurnAtom = atom(null, async (get, set, sessionId: string) => {
  const remote = get(activeRemoteAtom)
  await set(loadLatestTurnsAtom)
  if (remote === null || remote !== get(activeRemoteAtom)) return false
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
    const parts = turn.parts ?? [turn]
    const files = await Promise.all(
      parts.map((part) => agentCap.turnFiles(remote, { base: part.base, end: part.end })),
    )
    if (get(activeRemoteAtom) === remote)
      set(turnCountsAtom, (counts) => ({
        ...counts,
        [key]: new Set(files.flat().map((file) => file.path)).size,
      }))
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
    const parts = turn.parts ?? [turn]
    const results = await Promise.all(
      parts.map(async (part, index) => {
        const files = await agentCap.turnFiles(remote, { base: part.base, end: part.end })
        return files.map((file) => ({
          ...file,
          ...(parts.length > 1 ? { part: index + 1 } : {}),
        }))
      }),
    )
    const files = results.flat()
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

export const loadTurnDiffAtom = atom(null, async (get, set, selection: string | TurnFile) => {
  const path = typeof selection === 'string' ? selection : selection.path
  const turn = get(reviewTurnAtom)
  const remote = get(activeRemoteAtom)
  if (turn === null || remote === null) return
  const part = typeof selection === 'string' ? undefined : selection.part
  const range =
    turn.parts === undefined ? turn : part === undefined ? undefined : turn.parts[part - 1]
  if (range === undefined) return
  set(selectedTurnPartAtom, part)
  set(selectedTurnPathAtom, path)
  set(turnDiffAtom, null)
  try {
    const diff = await agentCap.turnDiff(remote, {
      base: range.base,
      end: range.end,
      path,
    })
    if (
      get(selectedTurnPathAtom) === path &&
      get(selectedTurnPartAtom) === part &&
      get(reviewTurnAtom) === turn &&
      get(activeRemoteAtom) === remote
    )
      set(turnDiffAtom, diff)
  } catch (error) {
    if (
      get(selectedTurnPathAtom) === path &&
      get(selectedTurnPartAtom) === part &&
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
  async (get, set, change: Parameters<typeof agentCap.revert>[1]) => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return
    await agentCap.revert(remote, change)
    if ('binary' in change && get(activeRemoteAtom) === remote) {
      toast.success(change.restore === null ? 'File removed' : 'File restored')
    }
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

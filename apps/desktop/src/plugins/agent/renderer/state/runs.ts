import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { reviewTurnAtom, turnReviewOpenAtom, type Turn, type TurnFile } from './turns'

const runRangesAtom = atom<Record<string, Turn>>({})
const runTurnsAtom = atom<Record<string, readonly Turn[]>>({})

export const runFilesAtom = atom<Record<string, TurnFile[]>>({})

export const runsReviewedAtom = atomWithStorage<Record<string, 'kept' | 'reverted'>>(
  'holi.agents.reviewed',
  {},
)

function rangesOf(turns: readonly Turn[]): Record<string, Turn> {
  const out: Record<string, Turn> = {}
  for (const turn of turns) {
    if (turn.sessionId === undefined) continue
    const have = out[turn.sessionId]
    out[turn.sessionId] =
      have === undefined
        ? { ...turn }
        : {
            ...have,
            base: turn.base,
            overlapped: have.overlapped === true || turn.overlapped === true,
          }
  }
  return out
}

const turnsOf = (turns: readonly Turn[], jobId: string): Turn[] =>
  turns.filter((turn) => turn.sessionId === jobId && turn.base !== turn.end)

async function filesOf(remote: string, turns: readonly Turn[]): Promise<TurnFile[]> {
  const files = new Map<string, TurnFile>()
  for (const turn of [...turns].reverse()) {
    const range = { base: turn.base, end: turn.end }
    for (const file of await agentCap.turnFiles(remote, range)) {
      const have = files.get(file.path)
      files.set(
        file.path,
        have === undefined
          ? file
          : { ...have, added: have.added + file.added, removed: have.removed + file.removed },
      )
    }
  }
  return [...files.values()]
}

export const loadRunChangesAtom = atom(null, async (get, set, jobIds: readonly string[]) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  let turns: Turn[]
  try {
    turns = await agentCap.turns(remote)
  } catch (error) {
    if (get(activeRemoteAtom) === remote) {
      toast.error('Could not load run changes', {
        description: error instanceof Error ? error.message : String(error),
      })
    }
    return
  }
  if (get(activeRemoteAtom) !== remote) return
  set(runRangesAtom, rangesOf(turns))
  set(runTurnsAtom, Object.fromEntries(jobIds.map((id) => [id, turnsOf(turns, id)])))
  const known = get(runFilesAtom)
  const next = { ...known }
  await Promise.all(
    jobIds.map(async (id) => {
      try {
        next[id] = await filesOf(remote, turnsOf(turns, id))
      } catch (error) {
        next[id] = []
        if (get(activeRemoteAtom) === remote) {
          toast.error('Could not load run changes', {
            description: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }),
  )
  if (get(activeRemoteAtom) === remote) set(runFilesAtom, next)
})

export const reviewRunAtom = atom(null, (get, set, jobId: string) => {
  const range = get(runRangesAtom)[jobId]
  if (range === undefined) return
  set(reviewTurnAtom, range)
  set(turnReviewOpenAtom, true)
})

export const keepRunAtom = atom(null, (_get, set, jobId: string) =>
  set(runsReviewedAtom, (r) => ({ ...r, [jobId]: 'kept' })),
)

export const revertRunAtom = atom(
  null,
  async (get, set, jobId: string): Promise<{ ok: true } | { ok: false; message: string }> => {
    const remote = get(activeRemoteAtom)
    const turns = get(runTurnsAtom)[jobId]
    if (remote === null || turns === undefined || turns.length === 0) {
      return { ok: false, message: 'There is nothing of this run to take back.' }
    }
    try {
      for (const { base, end } of turns) {
        for (const { path, status } of await agentCap.turnFiles(remote, { base, end })) {
          if (status === 'A') {
            await agentCap.revert(remote, { path, delete: true })
            continue
          }
          const { before, after } = await agentCap.turnDiff(remote, { base, end, path })
          await agentCap.revert(remote, { path, text: before, base: after })
        }
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    set(runsReviewedAtom, (r) => ({ ...r, [jobId]: 'reverted' }))
    return { ok: true }
  },
)

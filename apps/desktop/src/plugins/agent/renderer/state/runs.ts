import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { reviewTurnAtom, turnReviewOpenAtom, type Turn, type TurnFile } from './turns'

const runRangesAtom = atom<Record<string, Turn>>({})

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

export const loadRunChangesAtom = atom(null, async (get, set, jobIds: readonly string[]) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  let ranges: Record<string, Turn>
  try {
    ranges = rangesOf(await agentCap.turns(remote))
  } catch (error) {
    if (get(activeRemoteAtom) === remote) {
      toast.error('Could not load run changes', {
        description: error instanceof Error ? error.message : String(error),
      })
    }
    return
  }
  if (get(activeRemoteAtom) !== remote) return
  set(runRangesAtom, ranges)
  const known = get(runFilesAtom)
  const next = { ...known }
  await Promise.all(
    jobIds.map(async (id) => {
      const range = ranges[id]
      if (range === undefined) {
        next[id] = []
        return
      }
      try {
        next[id] = await agentCap.turnFiles(remote, { base: range.base, end: range.end })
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
    const range = get(runRangesAtom)[jobId]
    const files = get(runFilesAtom)[jobId]
    if (remote === null || range === undefined || files === undefined) {
      return { ok: false, message: 'There is nothing of this run to take back.' }
    }
    for (const file of files) {
      if (file.status === 'A') {
        await agentCap.revert(remote, { path: file.path, delete: true })
        continue
      }
      const { before } = await agentCap.turnDiff(remote, {
        base: range.base,
        end: range.end,
        path: file.path,
      })
      await agentCap.revert(remote, { path: file.path, text: before })
    }
    set(runsReviewedAtom, (r) => ({ ...r, [jobId]: 'reverted' }))
    return { ok: true }
  },
)

import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { activeRemoteAtom, toast } from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { reviewTurnAtom, turnReviewOpenAtom, type Turn, type TurnFile } from './turns'

const runTurnsAtom = atom<Record<string, readonly Turn[]>>({})

export const runFilesAtom = atom<Record<string, TurnFile[]>>({})

export const runsReviewedAtom = atomWithStorage<Record<string, 'kept' | 'reverted'>>(
  'holi.agents.reviewed',
  {},
)

const turnsOf = (turns: readonly Turn[], jobId: string): Turn[] =>
  turns.filter((turn) => turn.sessionId === jobId && turn.base !== turn.end)

function lastUnbrokenRange(turns: readonly Turn[]): Turn | undefined {
  let range = turns[0]
  for (const turn of turns.slice(1)) {
    if (range === undefined || turn.end !== range.base) break
    range = {
      ...range,
      base: turn.base,
      overlapped: range.overlapped === true || turn.overlapped === true,
    }
  }
  return range
}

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
  const range = lastUnbrokenRange(get(runTurnsAtom)[jobId] ?? [])
  if (range === undefined) return
  set(reviewTurnAtom, range)
  set(turnReviewOpenAtom, true)
})

export const keepRunAtom = atom(null, (_get, set, jobId: string) =>
  set(runsReviewedAtom, (r) => ({ ...r, [jobId]: 'kept' })),
)

type UndoStep = Awaited<ReturnType<typeof agentCap.turnDiff>> & {
  path: string
  created: boolean
  deleted: boolean
}

function encodeText(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let raw = ''
  for (let offset = 0; offset < bytes.length; offset += 8192)
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(raw)
}

function asBinary(step: UndoStep): UndoStep {
  if (step.binary) return step
  return {
    ...step,
    binary: true,
    before: step.created ? null : encodeText(step.before),
    after: step.deleted ? null : encodeText(step.after),
  }
}

async function undoSteps(remote: string, turns: readonly Turn[]): Promise<UndoStep[]> {
  const steps: UndoStep[] = []
  const latest = new Map<string, UndoStep>()
  for (const { base, end } of turns) {
    for (const { path, status } of await agentCap.turnFiles(remote, { base, end })) {
      const diff = await agentCap.turnDiff(remote, { base, end, path })
      if (diff.binary && status.startsWith('R'))
        throw new Error(`Cannot undo a renamed file: ${path}`)
      const step = { path, ...diff, created: status === 'A', deleted: status === 'D' }
      const newer = latest.get(path)
      if (newer !== undefined && newer.created === step.deleted) {
        const bytes = newer.binary || step.binary
        const right = bytes ? asBinary(newer) : newer
        const left = bytes ? asBinary(step) : step
        if (right.before === left.after) {
          Object.assign(newer, right, { before: left.before, created: step.created })
          continue
        }
      }
      latest.set(path, step)
      steps.push(step)
    }
  }
  return steps
}

export const revertRunAtom = atom(
  null,
  async (get, set, jobId: string): Promise<{ ok: true } | { ok: false; message: string }> => {
    const remote = get(activeRemoteAtom)
    const turns = get(runTurnsAtom)[jobId]
    if (remote === null || turns === undefined || turns.length === 0) {
      return { ok: false, message: 'There is nothing of this run to take back.' }
    }
    try {
      for (const step of await undoSteps(remote, turns)) {
        if (step.binary) {
          await agentCap.revert(remote, {
            path: step.path,
            binary: true,
            base: step.after,
            restore: step.before,
          })
          continue
        }
        const { path, before, after, created } = step
        await agentCap.revert(
          remote,
          created ? { path, delete: true, base: after } : { path, text: before, base: after },
        )
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    set(runsReviewedAtom, (r) => ({ ...r, [jobId]: 'reverted' }))
    return { ok: true }
  },
)

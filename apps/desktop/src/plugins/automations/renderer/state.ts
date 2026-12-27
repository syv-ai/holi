import { atom } from 'jotai'
import { runUnfinished } from '@holi/shared'
import {
  activeRemoteAtom,
  agentSessionRowsAtom,
  agentsSelectionAtom,
  type AgentsSessionItem,
  type PluginEventHandler,
  type PluginStore,
} from '@/plugin-api'
import { schedulesCap, type ScheduleSummary } from './schedules-cap'

export type { ScheduleSummary }

const AUTOMATIONS_OWNER = 'automations'

export const lastReadAutomationsAtom = atom<readonly ScheduleSummary[]>([])

export const automationsFaultAtom = atom<string | null>(null)

export const automationsAtom = atom((get): readonly ScheduleSummary[] =>
  get(automationsFaultAtom) === null ? get(lastReadAutomationsAtom) : [],
)

export const canAddAutomationAtom = atom((get) => get(automationsFaultAtom) === null)

export const automationsLoadedAtom = atom<'loading' | 'ready' | 'error'>('loading')

export const openAutomationAtom = atom((get) => {
  const sel = get(agentsSelectionAtom)
  return sel?.owner === AUTOMATIONS_OWNER ? sel.id : null
})

export const selectAutomationAtom = atom(null, (_get, set, id: string) =>
  set(agentsSelectionAtom, { owner: AUTOMATIONS_OWNER, id }),
)

const LISTED_RUNS = 5

export const automationSessionItemsAtom = atom((get): AgentsSessionItem[] =>
  get(automationsAtom).flatMap((s) =>
    s.runs
      .filter((r) => r.outcome === 'started' && r.jobId !== undefined)
      .slice(0, LISTED_RUNS)
      .map((r): AgentsSessionItem => {
        const ended = r.finishedAt === undefined ? undefined : Date.parse(r.finishedAt)
        return {
          key: `${AUTOMATIONS_OWNER}:${r.jobId!}`,
          jobId: r.jobId!,
          title: s.name,
          state: 'idle',
          updatedAt: ended ?? Date.parse(r.at),
          ...(ended === undefined ? {} : { endedAt: ended }),
          ...(s.model === undefined ? {} : { model: s.model }),
          by: { kind: 'automation', name: s.holiName ?? 'Automation' },
        }
      }),
  ),
)

export const DELETING_STOPS_ITS_RUN =
  'A run is in progress. Deleting this automation stops it. What the run already changed stays.'

export const automationsRunningAtom = atom((get): ReadonlySet<string> => {
  const sessions = get(agentSessionRowsAtom)
  const inProgress = (run: ScheduleSummary['runs'][number]): boolean => {
    const session = sessions.find((s) => s.id === run.jobId)
    if (run.outcome !== 'started' || session === undefined) return false
    return runUnfinished(run.finishedAt, session.state)
  }
  return new Set(
    get(lastReadAutomationsAtom).flatMap((s) => (s.runs.some(inProgress) ? [s.path] : [])),
  )
})

const removalsAtom = atom<ReadonlySet<string>>(new Set<string>())

const removalKey = (remote: string | null, path: string): string => `${remote}\0${path}`

export const automationsRemovingAtom = atom((get): ReadonlySet<string> => {
  const removals = get(removalsAtom)
  const remote = get(activeRemoteAtom)
  return new Set(
    get(lastReadAutomationsAtom).flatMap((s) =>
      removals.has(removalKey(remote, s.path)) ? [s.path] : [],
    ),
  )
})

export const removeAutomationAtom = atom(null, async (get, set, path: string): Promise<void> => {
  const remote = get(activeRemoteAtom)
  const key = removalKey(remote, path)
  if (remote === null || get(removalsAtom).has(key)) return
  set(removalsAtom, (all) => new Set([...all, key]))
  try {
    await schedulesCap.remove(remote, { schedule: path })
    if (get(activeRemoteAtom) === remote && get(openAutomationAtom) === path)
      set(selectAutomationAtom, 'list')
  } finally {
    set(removalsAtom, (all) => new Set([...all].filter((k) => k !== key)))
  }
})

const readsStartedAtom = atom(0)
const newestAnsweredReadAtom = atom(0)
const automationsReadEpochAtom = atom(0)

const readAutomationsAtom = atom(null, async (get, set, remote: string): Promise<void> => {
  const epoch = get(automationsReadEpochAtom)
  const read = get(readsStartedAtom) + 1
  set(readsStartedAtom, read)
  const outdated = (): boolean =>
    epoch !== get(automationsReadEpochAtom) ||
    remote !== get(activeRemoteAtom) ||
    read < get(newestAnsweredReadAtom)
  try {
    const list = await schedulesCap.list(remote)
    if (outdated()) return
    set(newestAnsweredReadAtom, read)
    if ('fault' in list) set(automationsFaultAtom, list.message)
    else {
      set(lastReadAutomationsAtom, list.schedules)
      set(automationsFaultAtom, null)
    }
    set(automationsLoadedAtom, 'ready')
  } catch (error) {
    if (!outdated()) throw error
  }
})

export const automationEvents: Readonly<Record<string, PluginEventHandler>> = {
  schedules: ({ remote }, store) => {
    if (remote !== store.get(activeRemoteAtom)) return
    void store.set(readAutomationsAtom, remote).catch(() => {})
  },
}

export const refreshAutomationsAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote !== null && get(automationsLoadedAtom) === 'ready')
    await set(readAutomationsAtom, remote).catch(() => {})
})

export const loadAutomationsAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const epoch = get(automationsReadEpochAtom)
  set(automationsLoadedAtom, 'loading')
  await set(readAutomationsAtom, remote).catch(() => {
    if (epoch === get(automationsReadEpochAtom)) set(automationsLoadedAtom, 'error')
  })
})

export function automationsVault(remote: string, store: PluginStore): () => void {
  const epoch = store.get(automationsReadEpochAtom) + 1
  store.set(automationsReadEpochAtom, epoch)
  let gone = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const attempt = (n: number): void => {
    void store.set(readAutomationsAtom, remote).catch(() => {
      if (gone) return
      if (n >= 5) store.set(automationsLoadedAtom, 'error')
      else timer = setTimeout(() => attempt(n + 1), 400 * (n + 1))
    })
  }
  attempt(0)
  return () => {
    gone = true
    if (timer !== null) clearTimeout(timer)
    if (store.get(automationsReadEpochAtom) !== epoch) return
    store.set(automationsReadEpochAtom, epoch + 1)
    store.set(automationsFaultAtom, null)
    store.set(lastReadAutomationsAtom, [])
    store.set(automationsLoadedAtom, 'loading')
  }
}

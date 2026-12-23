import { atom } from 'jotai'
import {
  activeRemoteAtom,
  agentsSelectionAtom,
  type AgentsSessionItem,
  type PluginEventHandler,
  type PluginStore,
} from '@/plugin-api'
import { schedulesCap, type ScheduleList, type ScheduleSummary } from './schedules-cap'

export type { ScheduleSummary }

const AUTOMATIONS_OWNER = 'automations'

const NO_AUTOMATIONS: ScheduleList = { schedules: [] }
const automationListAtom = atom<ScheduleList>(NO_AUTOMATIONS)

export const automationsAtom = atom((get): readonly ScheduleSummary[] => {
  const list = get(automationListAtom)
  return 'fault' in list ? [] : list.schedules
})

export const automationsFaultAtom = atom((get): string | null => {
  const list = get(automationListAtom)
  return 'fault' in list ? list.message : null
})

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

async function reload(remote: string, store: PluginStore): Promise<void> {
  const list = await schedulesCap.list(remote)
  if (remote !== store.get(activeRemoteAtom)) return
  store.set(automationListAtom, list)
  store.set(automationsLoadedAtom, 'ready')
}

export const automationEvents: Readonly<Record<string, PluginEventHandler>> = {
  schedules: ({ remote }, store) => {
    if (remote !== store.get(activeRemoteAtom)) return
    void reload(remote, store).catch(() => {})
  },
}

export const loadAutomationsAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  set(automationsLoadedAtom, 'loading')
  try {
    const list = await schedulesCap.list(remote)
    if (remote !== get(activeRemoteAtom)) return
    set(automationListAtom, list)
    set(automationsLoadedAtom, 'ready')
  } catch {
    if (remote === get(activeRemoteAtom)) set(automationsLoadedAtom, 'error')
  }
})

export function automationsVault(remote: string, store: PluginStore): () => void {
  let gone = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const attempt = (n: number): void => {
    void reload(remote, store).catch(() => {
      if (gone) return
      if (n >= 5) store.set(automationsLoadedAtom, 'error')
      else timer = setTimeout(() => attempt(n + 1), 400 * (n + 1))
    })
  }
  attempt(0)
  return () => {
    gone = true
    if (timer !== null) clearTimeout(timer)
    store.set(automationListAtom, NO_AUTOMATIONS)
    store.set(automationsLoadedAtom, 'loading')
  }
}

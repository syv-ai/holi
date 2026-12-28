import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import {
  activeRemoteAtom,
  agentProviderSettingAtom,
  agentSessionRowsAtom,
  agentsSelectionAtom,
  appModeAtom,
  openPathAtom,
  showAgentSessionAtom,
  toast,
  type AgentSessionRow,
  type AgentsSessionItem,
  type ArcadeCastMember,
  type AgentsStatus,
  type PluginEventHandler,
  type PluginStore,
} from '@/plugin-api'
import {
  globToRegExp,
  HOLI_COLOURS,
  runUnfinished,
  type HabitDraft,
  type HoliDraft,
} from '@holi/shared'
import { habitsCap } from './habits-cap'
import { holiCap, type HoliEdits, type HoliRun, type HoliSummary } from './holis-cap'

export type { HoliRun, HoliSummary }

export const HOLIS_OWNER = 'holis'

export const holisAtom = atom<HoliSummary[]>([])
export const holisLoadedAtom = atom<'loading' | 'ready' | 'error'>('loading')
export const holisEpochAtom = atom(0)

export const holiSeenAtom = atomWithStorage<Record<string, string>>('holi.agents.seen', {})

export const holiSeenKey = (remote: string | null, id: string): string => `${remote ?? ''}\0${id}`

type HoliState = 'needs-you' | 'working' | 'idle'

export type RunState = 'needs-you' | 'working' | 'done'

export function runState(run: HoliRun, sessions: readonly AgentSessionRow[]): RunState {
  const s = sessions.find((x) => x.id === run.jobId)
  if (s?.state === 'needs-you') return 'needs-you'
  if (s?.state === 'working') return 'working'
  return 'done'
}

function reportNeedsYou(run: HoliRun, seen: string | undefined): boolean {
  const report = run.report
  return report?.needsYou === true && (seen === undefined || report.at > seen)
}

export function runNeedsYou(
  run: HoliRun,
  sessions: readonly AgentSessionRow[],
  seen: string | undefined,
): boolean {
  return runState(run, sessions) === 'needs-you' || reportNeedsYou(run, seen)
}

export const holiStateAtom = atom((get) => {
  const sessions = get(agentSessionRowsAtom)
  const seen = get(holiSeenAtom)
  const out: Record<string, HoliState> = {}
  for (const h of get(holisAtom)) {
    out[h.id] = h.runs.some((r) =>
      runNeedsYou(r, sessions, seen[holiSeenKey(get(activeRemoteAtom), h.id)]),
    )
      ? 'needs-you'
      : h.runs.some((r) => runState(r, sessions) === 'working')
        ? 'working'
        : 'idle'
  }
  return out
})

export const holiOpenRunsAtom = atom(
  (get): Readonly<Record<string, { count: number; idle: boolean }>> => {
    const sessions = get(agentSessionRowsAtom)
    return Object.fromEntries(
      get(holisAtom).map((h) => {
        const open = sessions.filter(
          (s) => h.jobs?.includes(s.id) && runUnfinished(undefined, s.state),
        )
        return [h.path, { count: open.length, idle: open.some((s) => s.state === 'idle') }]
      }),
    )
  },
)

export const holiAsksAtom = atom((get) => {
  const seen = get(holiSeenAtom)
  const remote = get(activeRemoteAtom)
  return get(holisAtom).flatMap((h) =>
    h.runs.flatMap((run) =>
      reportNeedsYou(run, seen[holiSeenKey(remote, h.id)]) ? [{ holi: h, run }] : [],
    ),
  )
})

export const holisStatusAtom = atom((get): AgentsStatus => ({
  needsYou: get(holiAsksAtom).length,
  working: 0,
}))

const LISTED_RUNS = 10

const docName = (path: string): string => (path.split('/').pop() ?? path).replace(/\.md$/i, '')

export const holiSessionItemsAtom = atom((get): AgentsSessionItem[] => {
  const seen = get(holiSeenAtom)
  const remote = get(activeRemoteAtom)
  return get(holisAtom).flatMap((h) =>
    h.runs.slice(0, LISTED_RUNS).map((run): AgentsSessionItem => {
      const endedAt = run.report?.at ?? run.failure?.at
      const ended = endedAt === undefined ? undefined : Date.parse(endedAt)
      const asks = reportNeedsYou(run, seen[holiSeenKey(remote, h.id)])
      return {
        key: `${HOLIS_OWNER}:${run.jobId}`,
        jobId: run.jobId,
        title: docName(run.path),
        state: asks ? 'needs-you' : 'idle',
        ...(asks ? { waitingFor: 'Its report asks for you' } : {}),
        updatedAt: ended ?? Date.parse(run.at),
        ...(ended === undefined ? {} : { endedAt: ended }),
        location: run.path,
        by: {
          kind: 'holi',
          name: h.name,
          mascot: h.mascot ?? 'strategist',
          color: h.color ?? HOLI_COLOURS[0],
        },
      }
    }),
  )
})

export const holiSessionsStatusAtom = atom((get) => get(holisLoadedAtom))

export const holisArcadeCastAtom = atom((get): readonly ArcadeCastMember[] =>
  get(holisAtom)
    .filter((h) => h.status !== 'invalid')
    .map((h) => ({
      id: h.id,
      name: h.name,
      mascot: h.mascot ?? 'strategist',
      color: h.color ?? HOLI_COLOURS[0],
    })),
)

export const selectedHoliAtom = atom((get) => {
  const sel = get(agentsSelectionAtom)
  return sel?.owner === HOLIS_OWNER ? sel.id : null
})

export const openHoliAtom = atom(null, (_get, set, id: string) => {
  set(appModeAtom, 'agents')
  set(agentsSelectionAtom, { owner: HOLIS_OWNER, id })
})

export const openHoliFileAtom = atom(null, (_get, set, path: string) => {
  set(appModeAtom, 'documents')
  set(openPathAtom, path)
})

export function sendableFor(
  holis: readonly HoliSummary[],
  path: string,
): { takes: HoliSummary[]; rest: HoliSummary[] } {
  const takes: HoliSummary[] = []
  const rest: HoliSummary[] = []
  for (const h of holis) {
    if (h.status === 'invalid') continue
    const accepts = h.accepts ?? []
    if (accepts.length === 0 || accepts.some((g) => globToRegExp(g).test(path))) takes.push(h)
    else rest.push(h)
  }
  return { takes, rest }
}

const holisReadRevisionAtom = atom(0)

const refreshHolisAtom = atom(
  null,
  async (get, set, { remote, reportError = false }: { remote: string; reportError?: boolean }) => {
    const revision = get(holisReadRevisionAtom) + 1
    set(holisReadRevisionAtom, revision)
    const current = () =>
      revision === get(holisReadRevisionAtom) && remote === get(activeRemoteAtom)
    try {
      const list = await holiCap.list(remote)
      if (!current()) return
      set(holisAtom, list)
      set(holisLoadedAtom, 'ready')
    } catch (error) {
      if (reportError && current()) set(holisLoadedAtom, 'error')
      throw error
    }
  },
)

export const holiEvents: Readonly<Record<string, PluginEventHandler>> = {
  habits: ({ remote }, store) => {
    if (remote === store.get(activeRemoteAtom)) store.set(holisEpochAtom, (n) => n + 1)
  },
  holis: ({ remote }, store) => {
    if (remote !== store.get(activeRemoteAtom)) return
    store.set(holisEpochAtom, (n) => n + 1)
    void store.set(loadHolisAtom)
  },
  'holi-open': ({ remote, payload }, store) => {
    if (remote !== store.get(activeRemoteAtom)) return
    const p = payload as { holi?: unknown }
    if (typeof p?.holi !== 'string') return
    store.set(openHoliAtom, p.holi)
  },
}

export const loadHolisAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  set(holisLoadedAtom, 'loading')
  await set(refreshHolisAtom, { remote, reportError: true }).catch(() => {})
})

export function askSoon(ask: () => Promise<void>): () => void {
  let gone = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const attempt = (n: number): void => {
    void ask().catch(() => {
      if (gone || n >= 5) return
      timer = setTimeout(() => attempt(n + 1), 400 * (n + 1))
    })
  }
  attempt(0)
  return () => {
    gone = true
    if (timer !== null) clearTimeout(timer)
  }
}

export function holisVault(remote: string, store: PluginStore): () => void {
  let stopRead = () => {}
  let giveUp: ReturnType<typeof setTimeout> | undefined
  const invalidate = () => {
    stopRead()
    clearTimeout(giveUp)
    store.set(holisReadRevisionAtom, (n) => n + 1)
  }
  const refresh = () => {
    invalidate()
    if (remote !== store.get(activeRemoteAtom)) return
    store.set(holisLoadedAtom, 'loading')
    stopRead = askSoon(() => store.set(refreshHolisAtom, { remote }))
    giveUp = setTimeout(() => {
      if (store.get(holisLoadedAtom) === 'loading') store.set(holisLoadedAtom, 'error')
    }, 10_000)
  }
  const offProvider = store.sub(agentProviderSettingAtom, refresh)
  const offRemote = store.sub(activeRemoteAtom, refresh)
  refresh()
  return () => {
    offProvider()
    offRemote()
    invalidate()
    if (store.get(approvalRequestAtom)?.remote === remote) store.set(pendingApprovalAtom, null)
    store.set(holisAtom, [])
    store.set(holisLoadedAtom, 'loading')
  }
}

export type Result = { ok: true } | { ok: false; message: string }

const noVault = { ok: false as const, message: 'No vault is open.' }

export const failed = (err: unknown): { ok: false; message: string } => ({
  ok: false,
  message: err instanceof Error ? err.message : String(err),
})

const approvalRequestAtom = atom<{
  remote: string | null
  holi: HoliSummary
  path?: string
} | null>(null)
const approvalRequestVersionAtom = atom(0)

export const pendingApprovalAtom = atom(
  (get) => {
    const pending = get(approvalRequestAtom)
    if (pending === null || pending.remote !== get(activeRemoteAtom)) return null
    const current = get(holisAtom).find((h) => h.id === pending.holi.id)
    if (current === undefined) return pending
    return {
      ...pending,
      holi: {
        ...pending.holi,
        provider: current.provider,
        agentRun: current.agentRun,
      },
    }
  },
  (get, set, pending: { holi: HoliSummary; path?: string } | null) => {
    set(approvalRequestVersionAtom, (version) => version + 1)
    set(
      approvalRequestAtom,
      pending === null ? null : { ...pending, remote: get(activeRemoteAtom) },
    )
  },
)

export const sendToHoliAtom = atom(
  null,
  async (get, set, args: { holi: HoliSummary; path: string }): Promise<void> => {
    const notSent = (description: string): void => {
      toast.error(`Couldn’t send the document to ${args.holi.name}.`, { description })
    }
    const remote = get(activeRemoteAtom)
    if (remote === null) return notSent(noVault.message)
    if (args.holi.status !== 'approved') return set(pendingApprovalAtom, args)
    let session: string
    try {
      session = (await holiCap.send(remote, { holi: args.holi.id, path: args.path })).sessionId
    } catch (err) {
      return notSent(failed(err).message)
    }
    if (get(activeRemoteAtom) !== remote) return
    try {
      const shown = await set(showAgentSessionAtom, { session, live: true })
      if (!shown.ok) {
        toast.error(`Couldn’t open the session of ${args.holi.name}.`, {
          description: shown.message,
        })
      }
    } catch (err) {
      toast.error(`Couldn’t open the session of ${args.holi.name}.`, {
        description: failed(err).message,
      })
    }
  },
)

export const approvePendingAtom = atom(null, async (get, set): Promise<Result> => {
  const remote = get(activeRemoteAtom)
  const pending = get(pendingApprovalAtom)
  const version = get(approvalRequestVersionAtom)
  if (remote === null) return noVault
  if (pending === null || pending.holi.fingerprint === undefined) {
    return { ok: false, message: 'This Holi does not parse, so it cannot run.' }
  }
  const isCurrent = (): boolean =>
    get(activeRemoteAtom) === remote &&
    get(approvalRequestVersionAtom) === version &&
    get(approvalRequestAtom) !== null
  try {
    const approved = await holiCap.approve(remote, {
      holi: pending.holi.id,
      fingerprint: pending.holi.fingerprint,
    })
    if (!isCurrent()) {
      return { ok: true }
    }
    set(pendingApprovalAtom, null)
    if (pending.path !== undefined) {
      await set(sendToHoliAtom, { holi: approved, path: pending.path })
    }
    return { ok: true }
  } catch (err) {
    return isCurrent() ? failed(err) : { ok: true }
  }
})

export interface HoliWizard {
  mode: 'create' | 'learn'
  draft?: Partial<HoliDraft>
  skipIntro?: boolean
}
export const holiWizardAtom = atom<HoliWizard | null>(null)

export const createHoliAtom = atom(
  null,
  async (
    get,
    set,
    args: { draft: Partial<HoliDraft>; habit?: Omit<HabitDraft, 'holi'> },
  ): Promise<{ ok: true; warning?: string } | { ok: false; message: string }> => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return noVault
    let made: HoliSummary
    try {
      made = await holiCap.create(remote, args.draft)
    } catch (err) {
      return failed(err)
    }
    set(holisAtom, (list) => [...list.filter((h) => h.id !== made.id), made])
    set(openHoliAtom, made.id)
    let habitError: string | null = null
    if (args.habit !== undefined) {
      try {
        await habitsCap.save(remote, { draft: { ...args.habit, holi: made.id } })
      } catch (err) {
        habitError = failed(err).message
      }
    }
    set(holiWizardAtom, null)
    if (made.status !== 'approved' && made.fingerprint !== undefined) {
      set(pendingApprovalAtom, { holi: made })
    }
    return habitError === null
      ? { ok: true }
      : { ok: true, warning: `${made.name} is made, but its habit is not: ${habitError}` }
  },
)

export const updateHoliAtom = atom(
  null,
  async (
    _get,
    _set,
    args: { remote: string; holi: string; revision?: string; edits: HoliEdits },
  ): Promise<{ ok: true; updated: HoliSummary } | { ok: false; message: string }> => {
    try {
      const updated = await holiCap.update(args.remote, {
        holi: args.holi,
        revision: args.revision,
        edits: args.edits,
      })
      return { ok: true, updated }
    } catch (err) {
      return failed(err)
    }
  },
)

export type SettingsSection = 'general' | 'soul' | 'memory'
export const holiSettingsAtom = atom<{
  remote: string
  path: string
  section: SettingsSection
} | null>(null)

const removalsAtom = atom<ReadonlySet<string>>(new Set<string>())

const removalKey = (remote: string | null, path: string): string => `${remote}\0${path}`

export const holisRemovingAtom = atom((get): ReadonlySet<string> => {
  const removals = get(removalsAtom)
  const remote = get(activeRemoteAtom)
  return new Set(
    get(holisAtom).flatMap((h) => (removals.has(removalKey(remote, h.path)) ? [h.path] : [])),
  )
})

export const removeHoliAtom = atom(null, async (get, set, holi: HoliSummary): Promise<Result> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return noVault
  const key = removalKey(remote, holi.path)
  if (get(removalsAtom).has(key)) return { ok: true }
  set(removalsAtom, (all) => new Set([...all, key]))
  try {
    await holiCap.remove(remote, { holi: holi.path, link: holi.link === true })
    const open = get(holiSettingsAtom)
    if (open?.remote === remote && open.path === holi.path) set(holiSettingsAtom, null)
    return { ok: true }
  } catch (err) {
    return failed(err)
  } finally {
    set(removalsAtom, (all) => new Set([...all].filter((k) => k !== key)))
  }
})

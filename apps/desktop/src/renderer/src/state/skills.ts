import { atom, type createStore } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import type {
  SkillsStatus,
  SkillsUpdated,
  vaultCapabilities,
} from '../../../main/capabilities/vault-caps'
import { capClient } from '@/lib/cap-client'
import { toast } from '@/lib/toast'
import { agentSourceAtom } from './plugins'
import { activeRemoteAtom, activeRemoteRevisionValueAtom } from './vaults'

const skills =
  capClient<Pick<ReturnType<typeof vaultCapabilities>, 'skills.update' | 'skills.status'>>('skills')

const skillsStatusAtom = atom<(SkillsStatus & { remote: string }) | null>(null)
const skillsStatusErrorAtom = atom<{ remote: string; message: string } | null>(null)

export const openSkillsStatusErrorAtom = atom((get): string | null => {
  const error = get(skillsStatusErrorAtom)
  return error !== null && error.remote === get(activeRemoteAtom) ? error.message : null
})

export const openSkillsStatusAtom = atom((get): SkillsStatus | null => {
  const status = get(skillsStatusAtom)
  return status !== null && status.remote === get(activeRemoteAtom) ? status : null
})

const skillsNoticeStateAtom = atom<(SkillsUpdated & { remote: string }) | null>(null)

const skillsDismissedAtom = atomWithStorage<Record<string, string>>('holi:skillsDismissed', {})

const signature = (pending: readonly string[]): string => [...pending].sort().join('\n')

export const skillsOfferAtom = atom((get): readonly string[] | null => {
  const remote = get(activeRemoteAtom)
  const status = get(openSkillsStatusAtom)
  if (remote === null || status === null || status.pending.length === 0) return null
  if (status.autoUpdate) return null
  if (get(skillsDismissedAtom)[remote] === signature(status.pending)) return null
  return status.pending
})

export const dismissSkillsOfferAtom = atom(null, (get, set) => {
  const status = get(skillsStatusAtom)
  if (status === null) return
  set(skillsDismissedAtom, (d) => ({ ...d, [status.remote]: signature(status.pending) }))
})

export const skillsNoticeAtom = atom((get): SkillsUpdated | null => {
  const notice = get(skillsNoticeStateAtom)
  return notice !== null && notice.remote === get(activeRemoteAtom) ? notice : null
})

export const dismissSkillsNoticeAtom = atom(null, (_get, set) => set(skillsNoticeStateAtom, null))

export const mergeSkillsConflictsAtom = atom(null, async (get, set): Promise<void> => {
  const notice = get(skillsNoticeStateAtom)
  const agent = get(agentSourceAtom)
  if (notice?.conflicts == null || notice.remote !== get(activeRemoteAtom)) return
  try {
    if (agent === null) throw new Error('No agent is available.')
    const started = await set(agent.start, {
      name: 'Update skills',
      prompt: notice.conflicts.prompt,
    })
    if (!started.ok) throw new Error(started.message)
    if (get(skillsNoticeStateAtom) === notice) set(skillsNoticeStateAtom, null)
  } catch (err) {
    if (get(skillsNoticeStateAtom) === notice)
      toast.error(
        `Couldn’t start the skills merge. ${err instanceof Error ? err.message : String(err)}`,
      )
  }
})

const refreshSkillsAtom = atom(null, async (get, set): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  let status: SkillsStatus
  try {
    status = await skills.status(remote)
  } catch (err) {
    if (get(activeRemoteAtom) !== remote) return
    set(skillsStatusAtom, null)
    set(skillsStatusErrorAtom, {
      remote,
      message: err instanceof Error ? err.message : String(err),
    })
    return
  }
  if (get(activeRemoteAtom) !== remote) return
  set(skillsStatusErrorAtom, null)
  set(skillsStatusAtom, { ...status, remote })
})

type JotaiStore = ReturnType<typeof createStore>

export function watchPendingSkills(store: JotaiStore): () => void {
  const ask = () => {
    store.set(skillsNoticeStateAtom, null)
    void store.set(refreshSkillsAtom)
  }
  ask()
  const offRemote = store.sub(activeRemoteAtom, ask)
  const offNotice = window.holi.vault.onSkillsUpdated((notice) => {
    if (notice.remote !== store.get(activeRemoteAtom)) return
    store.set(skillsNoticeStateAtom, notice)
    void store.set(refreshSkillsAtom)
  })
  return () => {
    offRemote()
    offNotice()
  }
}

function notify(body: string): void {
  try {
    new Notification('Update skills', { body })
  } catch {}
}

export const updateSkillsAtom = atom(null, async (get, set): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const revision = get(activeRemoteRevisionValueAtom)
  let body: string
  try {
    const result = await skills.update(remote)
    if (get(activeRemoteRevisionValueAtom) !== revision) return
    body = result.summary
    if (result.conflicts === null) set(skillsNoticeStateAtom, null)
    else {
      set(skillsNoticeStateAtom, { ...result, remote })
      await set(mergeSkillsConflictsAtom)
      if (get(activeRemoteRevisionValueAtom) !== revision) return
      if (get(skillsNoticeStateAtom) === null) body = result.conflicts.summary
    }
  } catch (err) {
    body = err instanceof Error ? err.message : String(err)
  }
  notify(body)
  await set(refreshSkillsAtom)
})

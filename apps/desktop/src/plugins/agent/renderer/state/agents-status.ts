import { atom } from 'jotai'
import { activeVaultSettingsAtom, agentsSlotsAtom, type AgentsStatus } from '@/plugin-api'
import { inboxAtom } from './inbox'
import { agentSessionsAtom } from './sessions'

export const agentsStatusAtom = atom((get): AgentsStatus => {
  let needsYou = 0
  let working = 0
  for (const s of get(agentSessionsAtom)) {
    if (s.state === 'needs-you') needsYou++
    else if (s.state === 'working') working++
  }
  for (const slot of get(agentsSlotsAtom)) {
    if (slot.status === undefined) continue
    const s = get(slot.status)
    needsYou += s.needsYou
    working += s.working
  }
  return { needsYou, working }
})

export const inboxCountAtom = atom((get): number => {
  if (!get(activeVaultSettingsAtom)?.agentInbox) return 0
  const waiting = new Set(
    get(agentSessionsAtom)
      .filter((s) => s.state === 'needs-you')
      .map((s) => s.id),
  )
  const { entries, unread } = get(inboxAtom)
  let n = waiting.size
  n += entries
    .slice(0, unread)
    .filter((e) => e.session === undefined || !waiting.has(e.session)).length
  for (const slot of get(agentsSlotsAtom)) {
    if (slot.inbox !== undefined && slot.status !== undefined) n += get(slot.status).needsYou
  }
  return n
})

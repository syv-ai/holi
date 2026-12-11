import { atom } from 'jotai'
import { isAgentSurfacePath, type VaultSnapshot } from '@holi/shared'
import { storeTopic } from '../shared/bridge'
import {
  agentSessionRowsAtom,
  historyEpochsAtom,
  recentsAtom,
  snapshotAtom,
  syncStateAtom,
} from '@/plugin-api'

export const appPushSignaturesAtom = atom((get): Record<string, string> => {
  const snapshot = get(snapshotAtom)
  const epochs = get(historyEpochsAtom)
  const visible = Object.entries(epochs.byPath).filter(([p]) => !isAgentSurfacePath(p))
  const claimed = Object.entries(snapshot.claimed).map(([id, set]) => [
    id,
    JSON.stringify(set.items),
  ])
  return {
    ...Object.fromEntries(claimed),
    docs: snapshot.docs
      .filter((d) => !isAgentSurfacePath(d.path))
      .map((d) => `${d.path}@${d.updatedAt}`)
      .join('\n'),
    sync: JSON.stringify(get(syncStateAtom)),
    agent: JSON.stringify(get(agentSessionRowsAtom)),
    recents: JSON.stringify(get(recentsAtom)),
    history: `${epochs.all}:${visible.map(([p, n]) => `${p}=${n}`).join(',')}`,
  }
})

export function storeSignatures(snapshot: VaultSnapshot, bundle: string): Record<string, string> {
  const prefix = `${bundle}/data/`
  const byCollection: Record<string, string[]> = {}
  for (const f of snapshot.files) {
    if (!f.path.startsWith(prefix)) continue
    const [collection] = f.path.slice(prefix.length).split('/')
    if (collection === undefined) continue
    ;(byCollection[collection] ??= []).push(`${f.path}@${f.updatedAt}`)
  }
  return Object.fromEntries(
    Object.entries(byCollection).map(([c, files]) => [storeTopic(c), files.join('\n')]),
  )
}

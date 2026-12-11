import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { communityPluginsSignature, servedFile } from '@holi/shared'
import { activeRemoteAtom, snapshotAtom, type PluginStore } from '@/plugin-api'
import { communityCap } from './community-cap'
import type { PluginRow } from '../main/capabilities'
import type { ServerState } from '../main/supervisor'

export type { PluginRow, ServerState }

export const rowsAtom = atom<{ remote: string; rows: readonly PluginRow[] } | null>(null)

export const rowsErrorAtom = atom<string | null>(null)

export const dismissedNoticesAtom = atomWithStorage<Readonly<Record<string, readonly string[]>>>(
  'holi:community:dismissedNotices',
  {},
)

export const serversAtom = atom<Readonly<Record<string, ServerState>>>({})

export const updatesAtom = atom<Readonly<Record<string, string>>>({})

const requestFences = new WeakMap<
  PluginStore,
  { lifetime: number; rows: number; updates: number }
>()

function fenceFor(store: PluginStore) {
  let fence = requestFences.get(store)
  if (!fence) {
    fence = { lifetime: 0, rows: 0, updates: 0 }
    requestFences.set(store, fence)
  }
  return fence
}

function current(store: PluginStore, remote: string, lifetime: number): boolean {
  return store.get(activeRemoteAtom) === remote && fenceFor(store).lifetime === lifetime
}

export async function refreshUpdates(
  remote: string,
  store: PluginStore,
  fresh = false,
): Promise<void> {
  const fence = fenceFor(store)
  const lifetime = fence.lifetime
  const request = ++fence.updates
  try {
    const updates = await communityCap.updates(remote, { fresh })
    if (current(store, remote, lifetime) && fenceFor(store).updates === request) {
      store.set(updatesAtom, updates)
    }
  } catch (err) {
    if (current(store, remote, lifetime) && fenceFor(store).updates === request) {
      console.error('[community] updates:', err)
    }
  }
}

export const setupLogsAtom = atom<Readonly<Record<string, readonly string[]>>>({})

export function servingRow(rows: readonly PluginRow[], path: string): PluginRow | null {
  return rows.find((r) => r.running && servedFile(r, path) !== null) ?? null
}

export async function refreshRows(remote: string, store: PluginStore): Promise<void> {
  const fence = fenceFor(store)
  const lifetime = fence.lifetime
  const request = ++fence.rows
  try {
    const rows = await communityCap.list(remote)
    if (current(store, remote, lifetime) && fenceFor(store).rows === request) {
      store.set(rowsAtom, { remote, rows })
      store.set(rowsErrorAtom, null)
    }
  } catch (err) {
    if (current(store, remote, lifetime) && fenceFor(store).rows === request) {
      store.set(rowsErrorAtom, err instanceof Error ? err.message : String(err))
      console.error('[community] list:', err)
    }
  }
}

const signatureAtom = atom((get) => communityPluginsSignature(get(snapshotAtom).files))

export function followRows(remote: string, store: PluginStore): () => void {
  const fence = fenceFor(store)
  const lifetime = ++fence.lifetime
  void refreshRows(remote, store)
  void refreshUpdates(remote, store)
  const hourly = setInterval(() => void refreshUpdates(remote, store), 60 * 60 * 1000)
  let last = store.get(signatureAtom)
  const undo = store.sub(signatureAtom, () => {
    const next = store.get(signatureAtom)
    if (next === last) return
    last = next
    void refreshRows(remote, store)
  })
  return () => {
    const ownsLifetime = fenceFor(store).lifetime === lifetime
    if (ownsLifetime) fenceFor(store).lifetime++
    clearInterval(hourly)
    undo()
    if (ownsLifetime) {
      store.set(rowsAtom, null)
      store.set(rowsErrorAtom, null)
      store.set(serversAtom, {})
      store.set(updatesAtom, {})
    }
  }
}

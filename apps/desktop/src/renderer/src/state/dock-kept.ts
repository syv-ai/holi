/**
 * What a person keeps in the dock's launcher, per vault, on this machine.
 * Machine-local like the sidebar's pins: what one person keeps at hand is not
 * a decision about the vault.
 *
 * Board, Apps and the sidebar apps are always in the launcher, so they are
 * not kept; a New tab, the Agents home, a session and a surface tab are not
 * places to come back to.
 */
import { atom } from 'jotai'
import { parseTabKey } from './tab-descriptor'
import { activeRemoteAtom } from './vaults'

const NONE: readonly string[] = []

/** Whether the tab `key` names can be kept in the launcher. */
export function keepable(key: string): boolean {
  const kind = parseTabKey(key)?.kind
  return kind === 'doc' || kind === 'vault-app' || kind === 'graph' || kind === 'settings'
}

/** `kept` with `key` appended, or without it when it was kept. The same list
 *  for a key that cannot be kept, so a caller can tell a no-op. */
export function toggleKept(kept: readonly string[], key: string): readonly string[] {
  if (!keepable(key)) return kept
  return kept.includes(key) ? kept.filter((k) => k !== key) : [...kept, key]
}

function storageKey(remote: string): string {
  return `holi.dock.kept.${remote}`
}

/** A vault's stored list: its keepable keys, or nothing when what is stored
 *  is not a list. */
function readKept(remote: string): readonly string[] {
  try {
    const raw = localStorage.getItem(storageKey(remote))
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    if (!Array.isArray(parsed)) return NONE
    return parsed.filter((k): k is string => typeof k === 'string' && keepable(k))
  } catch {
    // Storage off, or text that is not JSON: nothing is kept.
    return NONE
  }
}

function writeKept(remote: string, kept: readonly string[]): void {
  try {
    localStorage.setItem(storageKey(remote), JSON.stringify(kept))
  } catch {
    // Storage off (a private window): what is kept lasts the session only.
  }
}

/** Remote → its list, for each vault toggled since launch. A vault not in it
 *  yet is read from storage. */
const keptByVaultAtom = atom<Record<string, readonly string[]>>({})

/** The open vault's kept keys, in the order they were kept; empty with no
 *  vault. Writing a key toggles it. */
export const dockKeptAtom = atom(
  (get): readonly string[] => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return NONE
    return get(keptByVaultAtom)[remote] ?? readKept(remote)
  },
  (get, set, key: string): void => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return
    const kept = get(dockKeptAtom)
    const next = toggleKept(kept, key)
    if (next === kept) return
    set(keptByVaultAtom, (all) => ({ ...all, [remote]: next }))
    writeKept(remote, next)
  },
)

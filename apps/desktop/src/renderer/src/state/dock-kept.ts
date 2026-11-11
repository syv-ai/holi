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
function toggleKept(kept: readonly string[], key: string): readonly string[] {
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

/** Remote → its list, for each vault changed since launch. A vault not in it
 *  yet is read from storage. */
const keptByVaultAtom = atom<Record<string, readonly string[]>>({})

/** The open vault's list: as changed since launch, else as stored. */
const keptAtom = atom((get): readonly string[] => {
  const remote = get(activeRemoteAtom)
  return remote === null ? NONE : (get(keptByVaultAtom)[remote] ?? readKept(remote))
})

/** The one writer of the open vault's list; the same list back writes nothing. */
const changeKeptAtom = atom(
  null,
  (get, set, change: (kept: readonly string[]) => readonly string[]): void => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return
    const kept = get(keptAtom)
    const next = change(kept)
    if (next === kept) return
    set(keptByVaultAtom, (all) => ({ ...all, [remote]: next }))
    writeKept(remote, next)
  },
)

/** The open vault's kept keys, in the order they were kept; empty with no
 *  vault. Writing a key toggles it. */
export const dockKeptAtom = atom(
  (get): readonly string[] => get(keptAtom),
  (_get, set, key: string): void => set(changeKeptAtom, (kept) => toggleKept(kept, key)),
)

/** What is kept follows its file: written with where each key goes when
 *  files move (`retargetKey`), so a renamed note stays in the dock. A key
 *  that lands on one already kept is not kept twice. */
export const retargetKeptAtom = atom(null, (_get, set, move: (key: string) => string): void =>
  set(changeKeptAtom, (kept) => {
    const moved = [...new Set(kept.map(move))]
    return moved.length === kept.length && moved.every((key, i) => key === kept[i]) ? kept : moved
  }),
)

import { isRemote, isValidWorkingCopyBranch } from '@holi/shared/mobile-path-safety'

export type VaultSelection = { remote: string; branch: string }
export interface VaultSelectionStore {
  get(key: string): string | undefined
  set(key: string, value: string): void
}
const KEY = 'holi.mobile.vault-selections'
const VERSION = 1

type State = { selections: VaultSelection[]; selected: string | null }
const identity = (remote: string) => remote.toLowerCase()
const safeError = () => new Error('Vault selections could not be read or saved')

export function createVaultSelectionRegistry(store: VaultSelectionStore) {
  const read = (): State => {
    let raw: string | undefined
    try {
      raw = store.get(KEY)
    } catch {
      throw safeError()
    }
    if (raw === undefined) return { selections: [], selected: null }
    let doc: unknown
    try {
      doc = JSON.parse(raw)
    } catch {
      throw safeError()
    }
    if (!doc || typeof doc !== 'object' || (doc as { version?: unknown }).version !== VERSION)
      throw safeError()
    const value = doc as { version: number; selections: unknown; selected: unknown }
    if (
      !Array.isArray(value.selections) ||
      !(value.selected === null || typeof value.selected === 'string')
    )
      throw safeError()
    const selections: VaultSelection[] = []
    const seen = new Set<string>()
    for (const item of value.selections) {
      if (!item || typeof item !== 'object') throw safeError()
      const { remote, branch } = item as Record<string, unknown>
      if (
        typeof remote !== 'string' ||
        typeof branch !== 'string' ||
        !isRemote(remote) ||
        !isValidWorkingCopyBranch(branch) ||
        seen.has(identity(remote))
      )
        throw safeError()
      seen.add(identity(remote))
      selections.push({ remote, branch })
    }
    if (
      value.selected !== null &&
      (typeof value.selected !== 'string' || !seen.has(identity(value.selected)))
    )
      throw safeError()
    return { selections, selected: value.selected }
  }
  const persist = (next: State) => {
    try {
      store.set(KEY, JSON.stringify({ version: VERSION, ...next }))
    } catch {
      throw safeError()
    }
  }
  return {
    list(): VaultSelection[] {
      return read().selections.map((entry) => ({ ...entry }))
    },
    selected(): VaultSelection | null {
      const state = read()
      return (
        state.selections.find(
          (entry) => identity(entry.remote) === (state.selected && identity(state.selected)),
        ) ?? null
      )
    },
    remember(selection: VaultSelection): void {
      if (
        !selection ||
        typeof selection.remote !== 'string' ||
        typeof selection.branch !== 'string' ||
        !isRemote(selection.remote) ||
        !isValidWorkingCopyBranch(selection.branch)
      )
        throw new Error('Invalid vault selection')
      const state = read(),
        id = identity(selection.remote)
      const selections = state.selections.filter((entry) => identity(entry.remote) !== id)
      selections.push({ remote: selection.remote, branch: selection.branch })
      persist({ ...state, selections })
    },
    activate(selection: VaultSelection): void {
      if (
        !selection ||
        typeof selection.remote !== 'string' ||
        typeof selection.branch !== 'string' ||
        !isRemote(selection.remote) ||
        !isValidWorkingCopyBranch(selection.branch)
      )
        throw new Error('Invalid vault selection')
      const state = read()
      const id = identity(selection.remote)
      const existing = state.selections.find((entry) => identity(entry.remote) === id)
      const selections = existing
        ? state.selections.map((entry) =>
            identity(entry.remote) === id
              ? { remote: existing.remote, branch: selection.branch }
              : entry,
          )
        : [...state.selections, { ...selection }]
      persist({ selections, selected: existing?.remote ?? selection.remote })
    },
    select(remote: string): void {
      if (typeof remote !== 'string' || !isRemote(remote))
        throw new Error('Invalid vault selection')
      const state = read()
      const match = state.selections.find((entry) => identity(entry.remote) === identity(remote))
      if (!match) throw new Error('Unknown vault selection')
      persist({ ...state, selected: match.remote })
    },
    forget(remote: string): void {
      if (typeof remote !== 'string' || !isRemote(remote))
        throw new Error('Invalid vault selection')
      const state = read(),
        id = identity(remote)
      if (!state.selections.some((entry) => identity(entry.remote) === id))
        throw new Error('Unknown vault selection')
      const selections = state.selections.filter((entry) => identity(entry.remote) !== id)
      persist({
        selections,
        selected: state.selected && identity(state.selected) === id ? null : state.selected,
      })
    },
  }
}

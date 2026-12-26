import { homedir } from 'node:os'
import { join } from 'node:path'
import { isRemote, type VaultEntry } from '@holi/shared'
import { jsonFileStore, type JsonFileStore } from '../json-file-store'

export function vaultRoot(): string {
  return process.env['HOLI_VAULT_ROOT'] || join(homedir(), 'Holi')
}

export function repoName(remote: string): string {
  return remote.slice(remote.indexOf('/') + 1)
}

export function clonePathFor(root: string, remote: string): string {
  if (!isRemote(remote)) throw new Error(`not an owner/repo remote: ${remote}`)
  return join(root, ...remote.split('/'))
}

const newestFirst = (entries: readonly VaultEntry[]): VaultEntry[] =>
  [...entries].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))

export class VaultRegistry {
  #store: JsonFileStore<VaultEntry[]>

  constructor(file: string) {
    this.#store = jsonFileStore(file, (raw) => (Array.isArray(raw) ? raw.filter(isEntry) : []), {
      cache: true,
      guard: { holds: 'list' },
    })
  }

  async list(): Promise<VaultEntry[]> {
    return newestFirst(await this.#store.read())
  }

  async add(entry: VaultEntry): Promise<VaultEntry[]> {
    return newestFirst(
      await this.#store.update((entries) => [
        ...entries.filter((e) => e.remote !== entry.remote),
        entry,
      ]),
    )
  }

  async remove(remote: string): Promise<VaultEntry[]> {
    return newestFirst(
      await this.#store.update((entries) => entries.filter((e) => e.remote !== remote)),
    )
  }

  async touch(remote: string, at: string): Promise<void> {
    if (!(await this.#store.read()).some((e) => e.remote === remote)) return
    await this.#store.update((entries) =>
      entries.map((e) => (e.remote === remote ? { ...e, lastOpenedAt: at } : e)),
    )
  }
}

function isEntry(value: unknown): value is VaultEntry {
  if (value === null || typeof value !== 'object') return false
  const e = value as Record<string, unknown>
  return (
    typeof e.remote === 'string' &&
    isRemote(e.remote) &&
    typeof e.path === 'string' &&
    typeof e.name === 'string' &&
    typeof e.lastOpenedAt === 'string'
  )
}

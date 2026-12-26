import { join } from 'node:path'
import { isPluginPath, parsePluginManifest, type PluginManifest } from '@holi/shared'
import { jsonFileStore } from '../../../main/plugin-api'

type InstallSource =
  | { kind: 'release'; repo: string; path: string; tag: string; commit: string }
  | { kind: 'dev'; folder: string }

type SetupState = 'none' | 'ok' | 'failed'

export interface Install {
  id: string
  source: InstallSource
  manifest: PluginManifest
  setup: SetupState
}

export interface InstallStore {
  list(): Promise<Install[]>
  get(id: string): Promise<Install | null>
  put(install: Install): Promise<void>
  setSetup(id: string, setup: SetupState): Promise<void>
  remove(id: string): Promise<Install | null>
  codeDir(install: Pick<Install, 'id' | 'source'>): string
  releaseDir(id: string, commit: string): string
  setupLog(id: string): string
}

export const pluginsDir = (userData: string): string => join(userData, 'plugins')

function parseInstalls(raw: unknown): Install[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry): Install[] => {
    if (typeof entry !== 'object' || entry === null) return []
    const { id, source, manifest, setup } = entry as Record<string, unknown>
    const parsed = parsePluginManifest(manifest)
    if (typeof id !== 'string' || !parsed.ok || parsed.value.id !== id) return []
    const s = source as Record<string, unknown> | null
    let src: InstallSource
    if (s?.kind === 'dev' && typeof s.folder === 'string') src = { kind: 'dev', folder: s.folder }
    else if (
      s?.kind === 'release' &&
      typeof s.repo === 'string' &&
      isPluginPath(s.path) &&
      typeof s.tag === 'string' &&
      typeof s.commit === 'string'
    )
      src = { kind: 'release', repo: s.repo, path: s.path, tag: s.tag, commit: s.commit }
    else return []
    const state: SetupState = setup === 'ok' || setup === 'failed' ? setup : 'none'
    return [{ id, source: src, manifest: parsed.value, setup: state }]
  })
}

export function createInstallStore(userData: string): InstallStore {
  const dir = pluginsDir(userData)
  const file = jsonFileStore(join(dir, 'installed.json'), parseInstalls, {
    cache: true,
    guard: { holds: 'list' },
  })
  const releaseDir = (id: string, commit: string) => join(dir, id, commit)
  return {
    list: () => file.read(),
    get: async (id) => (await file.read()).find((i) => i.id === id) ?? null,
    put: async (install) => {
      await file.update((all) => [...all.filter((i) => i.id !== install.id), install])
    },
    setSetup: async (id, setup) => {
      await file.update((all) => all.map((i) => (i.id === id ? { ...i, setup } : i)))
    },
    remove: async (id) => {
      let removed: Install | null = null
      await file.update((all) => {
        removed = all.find((i) => i.id === id) ?? null
        return all.filter((i) => i.id !== id)
      })
      return removed
    },
    codeDir: ({ id, source }) =>
      source.kind === 'dev' ? source.folder : join(releaseDir(id, source.commit), source.path),
    releaseDir,
    setupLog: (id) => join(dir, id, 'setup.log'),
  }
}

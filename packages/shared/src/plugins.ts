import type { PluginSetting } from './plugin-settings'
import type { TransformToggle } from './vault-settings'

export interface PluginInfo {
  id: string
  label: string
  default: boolean
  builtIn?: boolean
  description?: string
  whenOff?: string
  requires?: readonly string[]
  addsTo?: readonly string[]
  settings?: readonly PluginSetting[]
  transforms?: readonly TransformToggle[]
}

const PLUGIN_ID = /^[a-z][a-z0-9-]*$/

export function isPluginId(value: unknown): value is string {
  return typeof value === 'string' && PLUGIN_ID.test(value)
}

export interface PluginSettings {
  vault: Record<string, boolean>
  localOff: string[]
}

export type PluginStatus =
  | { kind: 'on' }
  | { kind: 'off-vault' }
  | { kind: 'off-here' }
  | { kind: 'needs'; missing: string[] }

export interface PluginResolution {
  running: ReadonlySet<string>
  status: ReadonlyMap<string, PluginStatus>
  addingTo: ReadonlyMap<string, readonly string[]>
}

export function resolvePlugins(
  settings: PluginSettings,
  known: readonly PluginInfo[],
): PluginResolution {
  const localOff = new Set(settings.localOff)
  const status = new Map<string, PluginStatus>()
  const running = new Set<string>()
  for (const p of known) {
    const kind = p.builtIn
      ? 'on'
      : !(settings.vault[p.id] ?? p.default)
        ? 'off-vault'
        : localOff.has(p.id)
          ? 'off-here'
          : 'on'
    status.set(p.id, { kind })
    if (kind === 'on') running.add(p.id)
  }
  for (let dropped = true; dropped;) {
    dropped = false
    for (const p of known) {
      if (!running.has(p.id)) continue
      const missing = (p.requires ?? []).filter((id) => !running.has(id))
      if (missing.length === 0) continue
      running.delete(p.id)
      status.set(p.id, { kind: 'needs', missing })
      dropped = true
    }
  }
  const addingTo = new Map<string, readonly string[]>()
  for (const id of running) {
    const adds = known.find((p) => p.id === id)?.addsTo ?? []
    const live = adds.filter((target) => running.has(target))
    addingTo.set(id, live)
  }
  return { running, status, addingTo }
}

export function optionalPlugins(known: readonly PluginInfo[]): PluginInfo[] {
  return known.filter((p) => p.builtIn !== true)
}

export const RETIRED_PLUGINS: readonly string[] = ['chat']

export function isBuiltInPlugin(id: string, known: readonly PluginInfo[]): boolean {
  return RETIRED_PLUGINS.includes(id) || known.some((p) => p.id === id && p.builtIn === true)
}

export function pluginLabels(ids: readonly string[], known: readonly PluginInfo[]): string {
  return ids.map((id) => known.find((p) => p.id === id)?.label ?? id).join(' and ')
}

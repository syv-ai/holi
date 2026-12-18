import { parse as parseYaml } from 'yaml'
import { isBuiltInPlugin, isPluginId, type PluginInfo, type PluginSettings } from './plugins'
import type { SettingTarget, VaultSettingOption } from './vault-settings'

export const PLUGINS_FILE = '.holi/settings/plugins.yaml'
export const PLUGINS_LOCAL_FILE = '.holi/settings/plugins.local.yaml'

export type PluginSettingType =
  | { kind: 'boolean' }
  | { kind: 'enum'; options: readonly VaultSettingOption[] }
  | { kind: 'number' }
  | { kind: 'text' }
  | { kind: 'list' }
  | { kind: 'switches' }

export interface PluginSetting {
  key: string
  label: string
  explanation: string
  type: PluginSettingType
  default: unknown
  target: SettingTarget
  localOnly?: boolean
}

export type PluginValues = Record<string, Record<string, unknown>>

export interface ResolvedPluginSettings {
  plugins: PluginSettings
  values: PluginValues
  warnings: string[]
}

const SETTING_KEY = /^[a-z][A-Za-z0-9]*$/

export const isPluginSettingKey = (key: string): boolean => SETTING_KEY.test(key)

function parseFile(text: string | null): Record<string, unknown> {
  if (text === null || text.trim() === '') return {}
  try {
    const parsed: unknown = parseYaml(text)
    return isMap(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readPluginValue(
  type: PluginSettingType,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; expected: string } {
  switch (type.kind) {
    case 'boolean':
      return typeof value === 'boolean'
        ? { ok: true, value }
        : { ok: false, expected: 'true or false' }
    case 'enum':
      return type.options.some((o) => o.value === value)
        ? { ok: true, value }
        : { ok: false, expected: `one of ${type.options.map((o) => String(o.value)).join(', ')}` }
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
        ? { ok: true, value }
        : { ok: false, expected: 'a number' }
    case 'text':
      return typeof value === 'string' ? { ok: true, value } : { ok: false, expected: 'text' }
    case 'list':
      return Array.isArray(value) && value.every((v) => typeof v === 'string')
        ? { ok: true, value: [...value] }
        : { ok: false, expected: 'a list of text' }
    case 'switches':
      return isMap(value) && Object.values(value).every((v) => typeof v === 'boolean')
        ? { ok: true, value: { ...value } }
        : { ok: false, expected: 'a name to true or false, for each name' }
  }
}

function fresh(value: unknown): unknown {
  if (Array.isArray(value)) return [...value]
  return isMap(value) ? { ...value } : value
}

function pluginBlock(
  file: Record<string, unknown>,
  warnings: string[],
  verb: 'dropped' | 'refused',
): Record<string, boolean> | null {
  if (!('plugins' in file)) return null
  const block = file.plugins
  if (!isMap(block)) {
    warnings.push(`${verb} "plugins": expected an object, got ${JSON.stringify(block)}`)
    return null
  }
  const out: Record<string, boolean> = {}
  for (const [id, on] of Object.entries(block)) {
    if (!isPluginId(id)) warnings.push(`${verb} "plugins.${id}": not a plugin id`)
    else if (typeof on !== 'boolean') {
      warnings.push(`${verb} "plugins.${id}": expected true or false, got ${JSON.stringify(on)}`)
    } else out[id] = on
  }
  return out
}

function withoutBuiltIn(
  block: Record<string, boolean>,
  known: readonly PluginInfo[],
): Record<string, boolean> {
  return Object.fromEntries(Object.entries(block).filter(([id]) => !isBuiltInPlugin(id, known)))
}

export function resolvePluginSettings(
  committedText: string | null,
  localText: string | null,
  known: readonly PluginInfo[],
): ResolvedPluginSettings {
  const committed = parseFile(committedText)
  const local = parseFile(localText)
  const warnings: string[] = []

  const vault = withoutBuiltIn(pluginBlock(committed, warnings, 'dropped') ?? {}, known)
  const localOff: string[] = []
  for (const [id, on] of Object.entries(
    withoutBuiltIn(pluginBlock(local, warnings, 'dropped') ?? {}, known),
  )) {
    if (on) {
      warnings.push(
        `dropped "plugins.${id}" in ${PLUGINS_LOCAL_FILE}: this machine can only turn a plugin off`,
      )
    } else localOff.push(id)
  }

  const values: PluginValues = {}
  for (const info of known) {
    const out: Record<string, unknown> = {}
    const blocks = [committed[info.id], local[info.id]].map((block) => {
      if (block === undefined) return {}
      if (isMap(block)) return block
      warnings.push(`dropped "${info.id}": expected an object, got ${JSON.stringify(block)}`)
      return {}
    })
    for (const setting of info.settings ?? []) {
      let raw: unknown
      const sources = setting.localOnly ? [blocks[1]!] : blocks
      for (const block of sources) if (setting.key in block) raw = block[setting.key]
      if (raw === undefined) {
        out[setting.key] = fresh(setting.default)
        continue
      }
      const read = readPluginValue(setting.type, raw)
      if (read.ok) out[setting.key] = read.value
      else {
        warnings.push(
          `dropped "${info.id}.${setting.key}": expected ${read.expected}, got ${JSON.stringify(raw)}`,
        )
        out[setting.key] = fresh(setting.default)
      }
    }
    values[info.id] = out
  }
  return { plugins: { vault, localOff }, values, warnings }
}

export function parsePluginSettingsPatch(
  json: string | null,
  known: readonly PluginInfo[],
): { patch: Record<string, unknown>; warnings: string[] } {
  const raw = parseFile(json)
  const patch: Record<string, unknown> = {}
  const warnings: string[] = []

  const block = pluginBlock(raw, warnings, 'refused')
  const plugins = block === null ? null : withoutBuiltIn(block, known)
  for (const id of Object.keys(block ?? {})) {
    if (plugins !== null && !(id in plugins)) {
      warnings.push(`refused "plugins.${id}": it is part of Holi, not a plugin to turn off`)
    }
  }
  if (plugins !== null && Object.keys(plugins).length > 0) patch.plugins = plugins

  for (const info of known) {
    if (!(info.id in raw)) continue
    const block = raw[info.id]
    if (!isMap(block)) {
      warnings.push(`refused "${info.id}": ${JSON.stringify(block)}`)
      continue
    }
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(block)) {
      const setting = (info.settings ?? []).find((s) => s.key === key)
      if (setting === undefined) {
        warnings.push(`refused "${info.id}.${key}": ${info.label} has no such setting`)
        continue
      }
      const read = readPluginValue(setting.type, value)
      if (read.ok) out[key] = read.value
      else warnings.push(`refused "${info.id}.${key}": ${JSON.stringify(value)}`)
    }
    if (Object.keys(out).length > 0) patch[info.id] = out
  }
  return { patch, warnings }
}

export function isPluginsFileKey(key: string, known: readonly PluginInfo[]): boolean {
  return key === 'plugins' || known.some((p) => p.id === key)
}

export function pluginSettingValue(values: PluginValues, info: PluginInfo, key: string): unknown {
  const setting = (info.settings ?? []).find((s) => s.key === key)
  if (setting === undefined) throw new Error(`${info.id} declares no setting ${key}`)
  const value = values[info.id]?.[key]
  return value === undefined ? fresh(setting.default) : value
}

export function pluginSettingsProblems(info: PluginInfo): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const setting of info.settings ?? []) {
    if (!isPluginSettingKey(setting.key)) {
      problems.push(`plugin ${info.id} setting ${setting.key} is not camelCase`)
    }
    if (seen.has(setting.key)) problems.push(`plugin ${info.id} declares ${setting.key} twice`)
    seen.add(setting.key)
    if (!readPluginValue(setting.type, setting.default).ok) {
      problems.push(`plugin ${info.id} setting ${setting.key} has a default its type refuses`)
    }
    if (setting.localOnly !== undefined && typeof setting.localOnly !== 'boolean') {
      problems.push(`plugin ${info.id} setting ${setting.key} localOnly must be boolean`)
    }
  }
  return problems
}

export function checkPluginCatalogue(known: readonly PluginInfo[]): void {
  const byId = new Map<string, PluginInfo>()
  for (const p of known) {
    if (!isPluginId(p.id)) throw new Error(`plugin id ${p.id} is not kebab-case`)
    if (byId.has(p.id)) throw new Error(`plugin ${p.id} is installed twice`)
    byId.set(p.id, p)
  }
  for (const p of known) {
    const missing = (p.requires ?? []).filter((id) => !byId.has(id))
    if (missing.length > 0) throw new Error(`plugin ${p.id} requires ${missing.join(', ')}`)
    const optional = p.builtIn
      ? (p.requires ?? []).filter((id) => byId.get(id)?.builtIn !== true)
      : []
    if (optional.length > 0) {
      throw new Error(`built-in ${p.id} requires the optional ${optional.join(', ')}`)
    }
    const absent = (p.addsTo ?? []).filter((id) => !byId.has(id) || id === p.id)
    if (absent.length > 0) throw new Error(`plugin ${p.id} adds to ${absent.join(', ')}`)
  }
  const done = new Set<string>()
  const visit = (id: string, path: string[]): void => {
    if (done.has(id)) return
    if (path.includes(id))
      throw new Error(`plugins require each other: ${[...path, id].join(' > ')}`)
    for (const next of byId.get(id)?.requires ?? []) visit(next, [...path, id])
    done.add(id)
  }
  for (const p of known) visit(p.id, [])
  const problems = known.flatMap(pluginSettingsProblems)
  if (problems.length > 0) throw new Error(problems.join('; '))
}

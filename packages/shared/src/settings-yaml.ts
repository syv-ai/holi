import { parseDocument, stringify as stringifyYaml } from 'yaml'
import { isBuiltInPlugin, type PluginInfo } from './plugins'
import { PLUGINS_FILE, PLUGINS_LOCAL_FILE, type PluginSettingType } from './plugin-settings'
import {
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  knownTransforms,
  transformDefaults,
  VAULT_SETTINGS,
  type SettingTarget,
  type SettingType,
} from './vault-settings'

export function parseSettingsText(text: string | null): Record<string, unknown> {
  if (text === null || text.trim() === '') return {}
  try {
    const doc = parseDocument(text)
    if (doc.errors.length > 0) return {}
    const value: unknown = doc.toJS()
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function legalValues(type: SettingType): string[] {
  if (type.kind === 'boolean') return ['One of: true, false']
  if (type.kind === 'flags') {
    return ['Each one is true or false. Naming one says nothing about the others.']
  }
  if (type.kind === 'view') {
    return [
      'A file\u2019s vault path (Notes/Plan.md), holi:daily for the day\u2019s note, holi:board, holi:graph, holi:apps, or holi:app:<id> for an app (holi:app:calendar).',
    ]
  }
  const shown = type.options.map((o) => `${inline(o.value)} (${o.label})`).join(', ')
  if (type.kind === 'number') {
    return [`Any positive number of bytes. What the pane offers: ${shown}`]
  }
  if (type.kind === 'enum') return [`One of: ${shown}`]
  return [`One of: ${shown}`, 'Or the id of an agent added in Settings, General, Agents.']
}

function inline(value: unknown): string {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const pairs = Object.entries(value).map(([key, inner]) => `${key}: ${inline(inner)}`)
    return `{ ${pairs.join(', ')} }`
  }
  return stringifyYaml(value, { lineWidth: 0 }).trim()
}

const FLOW_LIMIT = 2

function block(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  if (!Array.isArray(value) && Object.keys(value).length <= FLOW_LIMIT) return undefined
  return stringifyYaml(value, { lineWidth: 0 })
    .trimEnd()
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n')
}

function wrap(text: string, width = 76): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.match(/\{[^}]*\}|\S+/g) ?? []) {
    if (line === '') line = word
    else if (line.length + 1 + word.length <= width) line += ` ${word}`
    else {
      out.push(line)
      line = word
    }
  }
  if (line !== '') out.push(line)
  return out
}

export function writeSettingsText(
  values: Record<string, unknown>,
  target: SettingTarget,
  known: readonly PluginInfo[],
): string {
  const committed = target === 'committed'
  const lines: string[] = [
    ...wrap(
      committed
        ? `Every setting this vault has, and the vault\u2019s value for it. A COMMENTED line is not set: Holi\u2019s own default is in force, and a default can still improve later. Uncomment one to pin it for this vault.`
        : `This machine\u2019s overrides of the vault\u2019s settings. Each key here wins over the same key in ${SETTINGS_FILE}; one this file does not hold follows the vault.`,
    ).map((line) => `# ${line}`),
    '#',
    ...wrap(
      committed
        ? `This file is committed, so it travels with the vault and everyone who clones it gets these answers. An override for one machine alone lives in ${SETTINGS_LOCAL_FILE} beside it.`
        : `This file is never committed, so nobody else sees what it says.`,
    ).map((line) => `# ${line}`),
  ]

  const listed = committed
    ? VAULT_SETTINGS.filter((s) => s.personal !== true)
    : VAULT_SETTINGS.filter((s) => Object.prototype.hasOwnProperty.call(values, s.key))
  for (const setting of listed) {
    const has = Object.prototype.hasOwnProperty.call(values, setting.key)
    lines.push('', `# ── ${setting.label}`)
    for (const line of wrap(setting.explanation, 72)) lines.push(`#   ${line}`)
    for (const hint of legalValues(setting.type)) {
      for (const line of wrap(hint, 72)) lines.push(`#   ${line}`)
    }
    const fallback =
      setting.type.kind === 'flags'
        ? transformDefaults(knownTransforms(known))
        : setting.type.kind === 'view'
          ? null
          : setting.default
    const value = has ? values[setting.key] : fallback
    const nested = block(value)
    const mark = has ? '' : '# '
    if (nested === undefined) lines.push(`${mark}${setting.key}: ${inline(value)}`)
    else {
      lines.push(`${mark}${setting.key}:`)
      for (const line of nested.split('\n')) lines.push(`${mark}${line}`)
    }
  }

  const settingKeys = new Set(VAULT_SETTINGS.map((setting) => setting.key as string))
  const extra = Object.keys(values).filter((key) => !settingKeys.has(key))
  if (extra.length > 0) {
    lines.push('', '# ── Not settings Holi knows. Kept as you wrote them.')
    for (const key of extra) {
      const nested = block(values[key])
      if (nested === undefined) lines.push(`${key}: ${inline(values[key])}`)
      else {
        lines.push(`${key}:`)
        lines.push(nested)
      }
    }
  }
  return lines.join('\n') + '\n'
}

function pluginLegalValues(type: PluginSettingType): string {
  switch (type.kind) {
    case 'boolean':
      return 'true or false'
    case 'enum':
      return `one of ${type.options.map((o) => `${inline(o.value)} (${o.label})`).join(', ')}`
    case 'number':
      return 'a number'
    case 'text':
      return 'text'
    case 'list':
      return 'a list of text'
    case 'switches':
      return 'a name to true or false, for each name'
  }
}

function entryLines(key: string, value: unknown, indent: string, mark: string): string[] {
  const isEmpty = typeof value === 'object' && value !== null && Object.keys(value).length === 0
  if (typeof value !== 'object' || value === null || isEmpty) {
    return [`${mark}${indent}${key}: ${inline(value)}`]
  }
  const nested = stringifyYaml(value, { lineWidth: 0 }).trimEnd().split('\n')
  return [`${mark}${indent}${key}:`, ...nested.map((line) => `${mark}${indent}  ${line}`)]
}

export function writePluginSettingsText(
  values: Record<string, unknown>,
  target: SettingTarget,
  known: readonly PluginInfo[],
): string {
  const committed = target === 'committed'
  const lines: string[] = [
    ...wrap(
      `Which plugins this vault runs, and each plugin's own settings. A COMMENTED line is not set: the plugin's default is in force. Uncomment one to pin it.`,
    ).map((line) => `# ${line}`),
    '#',
    ...wrap(
      committed
        ? `This file is committed, so everyone who clones the vault gets these answers. Anything meant for this machine alone lives in ${PLUGINS_LOCAL_FILE} beside it.`
        : `This file is never committed. It is this machine's answer, and it overrides ${PLUGINS_FILE} key by key. It can turn a plugin off, never on.`,
    ).map((line) => `# ${line}`),
  ]
  lines.push(...pluginLines(values, target, known))

  for (const info of known) {
    const settings = (info.settings ?? []).filter((s) => s.target === target)
    if (settings.length === 0) continue
    const raw = values[info.id]
    if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
      lines.push('', `# ── ${info.label}`, `${info.id}: ${inline(raw)}`)
      continue
    }
    const answered = (raw ?? {}) as Record<string, unknown>
    lines.push('', `# ── ${info.label}`)
    for (const setting of settings) {
      for (const line of wrap(
        `${setting.key}: ${setting.explanation} ${capitalise(pluginLegalValues(setting.type))}.`,
        72,
      )) {
        lines.push(`#   ${line}`)
      }
    }
    const live = settings.some((s) => s.key in answered)
    lines.push(`${live ? '' : '# '}${info.id}:`)
    for (const setting of settings) {
      const has = setting.key in answered
      const value = has ? answered[setting.key] : setting.default
      if (!live) lines.push(...entryLines(setting.key, value, '  ', '# '))
      else if (has) lines.push(...entryLines(setting.key, value, '  ', ''))
      else lines.push(...entryLines(setting.key, value, '', '  # '))
    }
    for (const [key, value] of Object.entries(answered)) {
      if (!settings.some((s) => s.key === key)) lines.push(...entryLines(key, value, '  ', ''))
    }
  }

  const owned = new Set([
    'plugins',
    ...known.filter((p) => (p.settings ?? []).some((s) => s.target === target)).map((p) => p.id),
  ])
  const extra = Object.keys(values).filter((key) => !owned.has(key))
  if (extra.length > 0) {
    lines.push('', '# ── Not settings this build knows. Kept as you wrote them.')
    for (const key of extra) lines.push(...entryLines(key, values[key], '', ''))
  }
  return lines.join('\n') + '\n'
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

function pluginLines(
  values: Record<string, unknown>,
  target: SettingTarget,
  known: readonly PluginInfo[],
): string[] {
  const has = Object.prototype.hasOwnProperty.call(values, 'plugins')
  const value = values.plugins
  const answered =
    has && typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>).filter(
            ([id]) => !isBuiltInPlugin(id, known),
          ),
        )
      : null
  const out: string[] = ['', '# ── Plugins']

  if (target === 'local') {
    if (!has || (answered !== null && Object.keys(answered).length === 0)) return []
    out.push(
      ...wrap(
        `false turns a plugin off on this machine alone. Only ${PLUGINS_FILE} turns one on.`,
        72,
      ).map((line) => `#   ${line}`),
    )
  } else {
    out.push(
      ...wrap(
        'What this vault runs beyond the core. Each plugin is true or false; a commented one runs as its default says.',
        72,
      ).map((line) => `#   ${line}`),
    )
  }

  if (has && answered === null) {
    out.push(`plugins: ${inline(value)}`)
    return out
  }
  const live = answered !== null && Object.keys(answered).length > 0
  const unset = (id: string, on: boolean) =>
    live ? `  # ${id}: ${inline(on)}` : `#   ${id}: ${inline(on)}`
  const entries: string[] = []
  const optional = known.filter((p) => p.builtIn !== true)
  for (const plugin of target === 'committed' ? optional : []) {
    if (answered === null || !(plugin.id in answered))
      entries.push(unset(plugin.id, plugin.default))
    else entries.push(`  ${plugin.id}: ${inline(answered[plugin.id])}`)
  }
  for (const [id, on] of Object.entries(answered ?? {})) {
    if (target === 'local' || !known.some((p) => p.id === id))
      entries.push(`  ${id}: ${inline(on)}`)
  }
  if (entries.length === 0) out.push('# plugins: {}')
  else out.push(`${live ? '' : '# '}plugins:`, ...entries)
  return out
}

export function seedSettingsText(
  values: Record<string, unknown>,
  target: SettingTarget,
  known: readonly PluginInfo[],
): string {
  return writeSettingsText(values, target, known)
}

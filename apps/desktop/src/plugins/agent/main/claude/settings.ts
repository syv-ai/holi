import { createHash } from 'node:crypto'
import { SeedFileError, type SettingsFragment } from '../../../../main/plugin-api'

export const SETTINGS = '.claude/settings.json'
export const LOCAL_SETTINGS = '.claude/settings.local.json'

export const hookScript = (script: string) => `.claude/hooks/${script}.mjs`

export const hookCommand = (script: string, args: string[] = []) =>
  [`node "$CLAUDE_PROJECT_DIR/${hookScript(script)}"`, ...args].join(' ')

export type Json = Record<string, unknown>

export const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function settingsIn(text: string | null): Json | null {
  if (text === null || text.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function settingsFault({ hooks, permissions }: Json): string | null {
  if (hooks !== undefined) {
    if (!isObject(hooks)) return 'hooks must be an object'
    for (const [event, groups] of Object.entries(hooks)) {
      const field = 'hooks.' + JSON.stringify(event).slice(1, -1)
      if (!Array.isArray(groups)) return field + ' must be an array'
      for (const [index, group] of groups.entries()) {
        if (!isObject(group)) return field + '[' + index + '] must be an object'
        if (!Array.isArray(group.hooks)) return field + '[' + index + '].hooks must be an array'
      }
    }
  }
  if (permissions !== undefined) {
    if (!isObject(permissions)) return 'permissions must be an object'
    for (const kind of ['ask', 'allow', 'deny']) {
      if (permissions[kind] !== undefined && !Array.isArray(permissions[kind]))
        return 'permissions.' + kind + ' must be an array'
    }
  }
  return null
}

export function readSettings(rel: string, text: string | null, consequence: string): Json {
  const settings = settingsIn(text)
  if (settings === null) throw new SeedFileError(rel, `is not a JSON object, so ${consequence}`)
  const fault = settingsFault(settings)
  if (fault) throw new SeedFileError(rel, fault + ', so ' + consequence)
  return settings
}

function fillAbsent(target: Json, base: Json): void {
  for (const [key, value] of Object.entries(base)) {
    if (target[key] === undefined) target[key] = structuredClone(value)
    else if (isObject(target[key]) && isObject(value)) fillAbsent(target[key], value)
  }
}

function removeRetired(
  settings: Json,
  fragments: readonly SettingsFragment[],
  read: (rel: string) => string | null,
): void {
  const hashes = fragments.flatMap((f) => {
    const hooks = f.retired?.hooks
    if (hooks === undefined) return []
    const text = read(hooks.replacedBy)
    return text !== null && hooks.holding.every((part) => text.includes(part)) ? hooks.sha256 : []
  })
  const isRetiredHook = (hook: unknown) =>
    isObject(hook) &&
    typeof hook.command === 'string' &&
    hashes.includes(createHash('sha256').update(hook.command).digest('hex'))
  if (hashes.length > 0 && isObject(settings.hooks)) {
    for (const [event, entries] of Object.entries(settings.hooks)) {
      if (!Array.isArray(entries)) continue
      const next: unknown[] = []
      for (const entry of entries) {
        if (!isObject(entry) || !Array.isArray(entry.hooks) || !entry.hooks.some(isRetiredHook)) {
          next.push(entry)
          continue
        }
        const hooks = entry.hooks.filter((hook) => !isRetiredHook(hook))
        if (hooks.length > 0) next.push({ ...entry, hooks })
      }
      settings.hooks[event] = next
    }
  }
  const rules = fragments.flatMap((f) => f.retired?.ask ?? [])
  if (isObject(settings.permissions) && Array.isArray(settings.permissions.ask)) {
    settings.permissions.ask = settings.permissions.ask.filter(
      (rule) => !rules.includes(rule as string),
    )
  }
}

export function mergeClaudeSettings(
  existing: string | null,
  base: Json,
  fragments: readonly SettingsFragment[],
  has: (rel: string) => boolean,
  read: (rel: string) => string | null = () => null,
): string | null {
  const settings = settingsIn(existing)
  if (settings === null || settingsFault(settings)) return null
  const before = JSON.stringify(settings)
  removeRetired(settings, fragments, read)

  for (const fragment of fragments) {
    for (const hook of fragment.hooks ?? []) {
      const script = 'script' in hook ? hookScript(hook.script) : undefined
      if (script !== undefined && !has(script)) continue
      const command = 'command' in hook ? hook.command : hookCommand(hook.script, hook.args)
      if (!isObject(settings.hooks)) settings.hooks = {}
      const hooks = settings.hooks as Json
      const entries = Array.isArray(hooks[hook.event]) ? (hooks[hook.event] as unknown[]) : []
      const present = entries.some((entry) => {
        if (!isObject(entry) || entry.matcher !== hook.matcher || !Array.isArray(entry.hooks)) {
          return false
        }
        return script === undefined
          ? entry.hooks.some((item) => isObject(item) && item.command === command)
          : JSON.stringify(entry.hooks).includes(script)
      })
      if (present) continue
      hooks[hook.event] = [
        ...entries,
        {
          ...(hook.matcher === undefined ? {} : { matcher: hook.matcher }),
          hooks: [{ type: 'command', command }],
        },
      ]
    }
  }

  fillAbsent(settings, base)

  for (const fragment of fragments) {
    for (const kind of ['ask', 'allow', 'deny'] as const) {
      const rules = fragment.permissions?.[kind] ?? []
      if (rules.length === 0) continue
      if (!isObject(settings.permissions)) settings.permissions = {}
      const permissions = settings.permissions as Json
      const have = Array.isArray(permissions[kind]) ? (permissions[kind] as unknown[]) : []
      const missing = rules.filter((rule) => !have.includes(rule))
      if (missing.length > 0) permissions[kind] = [...have, ...missing]
    }
  }

  return JSON.stringify(settings) === before ? null : JSON.stringify(settings, null, 2) + '\n'
}

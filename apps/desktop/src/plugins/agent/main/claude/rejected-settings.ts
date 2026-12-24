import settingsTypes from './settings-types.json'
import { isObject, type Json } from './settings'

const DEFAULT_MODES = [
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'default',
  'dontAsk',
  'manual',
  'plan',
]

const PERMISSION_FLAGS = [
  'blockReadsOutsideWorkingDirectories',
  'blockWritesOutsideWorkingDirectories',
  'denyInsteadOfPrompting',
]

const GUARDING_EVENTS = ['PreToolUse', 'PermissionRequest']

const HOOK_NEEDS: Record<string, readonly string[]> = {
  command: ['command'],
  prompt: ['prompt'],
  agent: ['prompt'],
  http: ['url'],
  mcp_tool: ['server', 'tool'],
}

const typeOf = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value

const isText = (value: unknown): boolean => typeof value === 'string'

function permissionsFault(permissions: Json): string | null {
  const wrong: Record<string, (value: unknown) => boolean> = {
    defaultMode: (value) => !DEFAULT_MODES.includes(value as string),
    additionalDirectories: (value) => !Array.isArray(value) || !value.every(isText),
  }
  for (const key of ['allow', 'ask', 'deny']) wrong[key] = (value) => !Array.isArray(value)
  for (const key of ['disableAutoMode', 'disableBypassPermissionsMode'])
    wrong[key] = (value) => value !== 'disable'
  for (const key of PERMISSION_FLAGS) wrong[key] = (value) => typeof value !== 'boolean'
  const key = Object.keys(wrong).find(
    (name) => permissions[name] !== undefined && wrong[name]!(permissions[name]),
  )
  return key === undefined ? null : `permissions.${key}`
}

function isLoadableHook(hook: unknown): boolean {
  if (!isObject(hook)) return false
  const { type, timeout } = hook
  const needs =
    typeof type === 'string' && Object.hasOwn(HOOK_NEEDS, type) ? HOOK_NEEDS[type] : undefined
  return (
    needs !== undefined &&
    needs.every((key) => isText(hook[key])) &&
    (timeout === undefined || (typeof timeout === 'number' && timeout > 0))
  )
}

function guardingHooksFault(hooks: Json): string | null {
  for (const event of GUARDING_EVENTS) {
    const groups = hooks[event]
    if (groups === undefined || groups === null) continue
    const loadable =
      Array.isArray(groups) &&
      groups.every(
        (group) =>
          isObject(group) &&
          (group.matcher === undefined || isText(group.matcher)) &&
          Array.isArray(group.hooks) &&
          group.hooks.every(isLoadableHook),
      )
    if (!loadable) return `hooks.${event}`
  }
  return null
}

export function rejectedSetting(settings: Json): string | null {
  for (const [types, keys] of Object.entries(settingsTypes)) {
    const key = keys.find(
      (name) => settings[name] !== undefined && !types.split('|').includes(typeOf(settings[name])),
    )
    if (key !== undefined) return key
  }
  return (
    (isObject(settings.permissions) ? permissionsFault(settings.permissions) : null) ??
    (isObject(settings.hooks) ? guardingHooksFault(settings.hooks) : null)
  )
}

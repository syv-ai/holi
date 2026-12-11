import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { holiCompletion } from './completion'
import type { Extension } from '@codemirror/state'
import { SETTINGS_FILE, SETTINGS_LOCAL_FILE, VAULT_SETTINGS } from '@holi/shared'
import type { VaultSetting } from '@holi/shared'

function isSettingsFile(path: string): boolean {
  return path === SETTINGS_FILE || path === SETTINGS_LOCAL_FILE
}

const VALUE_POSITION = /^(\s*)(?:#\s*)?([A-Za-z][A-Za-z0-9-]*):[ \t]*(.*)$/

const KEY_POSITION = /^(\s*)(?:#\s*)?([A-Za-z][A-Za-z0-9-]*)?$/

function flagKeys(): { key: string; explanation: string }[] {
  const hooks = VAULT_SETTINGS.find((s) => s.type.kind === 'flags')
  if (hooks === undefined || hooks.type.kind !== 'flags') return []
  return hooks.type.flags.map((f) => ({ key: f.key, explanation: f.explanation }))
}

const BOOLEANS: Completion[] = [
  { label: 'true', type: 'keyword' },
  { label: 'false', type: 'keyword' },
]

function literal(value: unknown): string {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return `{ ${Object.entries(value)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(', ')} }`
  }
  return String(value)
}

function valuesFor(key: string): Completion[] | null {
  const setting = VAULT_SETTINGS.find((s) => s.key === key)
  if (setting === undefined) {
    return flagKeys().some((f) => f.key === key) ? BOOLEANS : null
  }
  const type = setting.type
  if (type.kind === 'boolean') return BOOLEANS
  if (type.kind === 'flags' || type.kind === 'view') return null
  return type.options.map((option) => ({
    label: literal(option.value),
    detail: option.label,
    info: option.hint,
    type: 'constant',
  }))
}

function settingKeys(): Completion[] {
  const own = VAULT_SETTINGS.map((s: VaultSetting) => ({
    label: s.key,
    detail: s.label,
    info: s.explanation,
    type: 'property',
    apply: `${s.key}: `,
  }))
  return [
    ...own,
    ...flagKeys().map((f) => ({
      label: f.key,
      detail: f.explanation,
      type: 'property',
      apply: `${f.key}: `,
    })),
  ]
}

function source() {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)

    const value = VALUE_POSITION.exec(before)
    if (value !== null) {
      const options = valuesFor(value[2]!)
      if (options === null) return null
      return {
        from: context.pos - value[3]!.length,
        options,
        validFor: /^[^\s].*$/,
      }
    }

    const key = KEY_POSITION.exec(before)
    if (key === null) return null
    const typed = key[2] ?? ''
    if (typed === '' && !context.explicit) return null
    return { from: context.pos - typed.length, options: settingKeys(), validFor: /^\w*$/ }
  }
}

export function settingsCompletion(path: string): Extension[] {
  if (!isSettingsFile(path)) return []
  return [holiCompletion([source()])]
}

/** @public */
export const settingsCompletionSource = source

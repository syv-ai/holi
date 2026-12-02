/**
 * Suggestions while you type in a settings file: keys, and the values a key
 * accepts. Autocompletion rather than an inline control: it costs no space
 * while reading, and a suggestion is not a closed set (a numeric setting can
 * offer common sizes and still take any value).
 *
 * Line matching, not the YAML syntax tree: `writeSettingsText` generates these
 * files so their shape is known, and a half-typed line is not valid YAML.
 */
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { holiCompletion } from './completion'
import type { Extension } from '@codemirror/state'
import { SETTINGS_FILE, SETTINGS_LOCAL_FILE, VAULT_SETTINGS } from '@holi/shared'
import type { VaultSetting } from '@holi/shared'

/** Whether a path is one of the two settings files, which take the same keys:
 *  the vault's value, or this machine's override of it. */
function isSettingsFile(path: string): boolean {
  return path === SETTINGS_FILE || path === SETTINGS_LOCAL_FILE
}

/** `dailyNotes: tr` → the key and what has been typed of the value. `null` when
 *  the cursor is not after a `key:` on this line. */
const VALUE_POSITION = /^(\s*)(?:#\s*)?([A-Za-z][A-Za-z0-9-]*):[ \t]*(.*)$/

/** `  dail` → an unfinished key. Also matches inside a comment, so uncommenting
 *  a line and retyping it still completes. */
const KEY_POSITION = /^(\s*)(?:#\s*)?([A-Za-z][A-Za-z0-9-]*)?$/

/** The flag switches under `hooks`, as completable keys. They live inside the
 *  `hooks` setting's type, not in `VAULT_SETTINGS` by name. */
function flagKeys(): { key: string; explanation: string }[] {
  const hooks = VAULT_SETTINGS.find((s) => s.type.kind === 'flags')
  if (hooks === undefined || hooks.type.kind !== 'flags') return []
  return hooks.type.flags.map((f) => ({ key: f.key, explanation: f.explanation }))
}

const BOOLEANS: Completion[] = [
  { label: 'true', type: 'keyword' },
  { label: 'false', type: 'keyword' },
]

/** A value, written the way it goes in a file: `{ kind: daily }`, not the label
 *  the settings pane shows. */
function literal(value: unknown): string {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return `{ ${Object.entries(value)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(', ')} }`
  }
  return String(value)
}

/** What the key on this line will accept. */
function valuesFor(key: string): Completion[] | null {
  const setting = VAULT_SETTINGS.find((s) => s.key === key)
  if (setting === undefined) {
    // A `hooks` flag: its own line, its own true/false.
    return flagKeys().some((f) => f.key === key) ? BOOLEANS : null
  }
  const type = setting.type
  if (type.kind === 'boolean') return BOOLEANS
  if (type.kind === 'flags' || type.kind === 'view') return null
  return type.options.map((option) => ({
    label: literal(option.value),
    // The settings pane's wording, so file and pane explain a choice alike.
    detail: option.label,
    info: option.hint,
    type: 'constant',
  }))
}

/** The settings a settings file may carry, as completable keys. */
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
        // Without this, a list filtered to nothing stays closed when you delete
        // back to the colon.
        validFor: /^[^\s].*$/,
      }
    }

    const key = KEY_POSITION.exec(before)
    if (key === null) return null
    const typed = key[2] ?? ''
    // An empty line only completes when asked (⌃Space).
    if (typed === '' && !context.explicit) return null
    return { from: context.pos - typed.length, options: settingKeys(), validFor: /^\w*$/ }
  }
}

/** Completion for `.holi/settings/app.yaml` and its local sibling; nothing for
 *  anything else. */
export function settingsCompletion(path: string): Extension[] {
  if (!isSettingsFile(path)) return []
  return [holiCompletion([source()])]
}

/**
 * The source alone, for tests.
 * @public exported for its test
 */
export const settingsCompletionSource = source

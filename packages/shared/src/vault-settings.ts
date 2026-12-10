/**
 * The vault's own settings: the pure core (parse → merge → validate → default).
 * See docs/features/settings.md.
 *
 * Two files, both optional: `.holi/settings/app.yaml` (committed, shared with
 * everyone who clones the vault) and `.holi/settings/app.local.yaml` (gitignored,
 * this machine only), the second overriding the first **per key**. Same layering
 * as `theme.ts` and `icon-map.ts`: you can disagree with the vault on your own
 * laptop without touching what your collaborators see.
 *
 * **This is a trust boundary.** In a shared vault the committed file was written
 * by somebody else. Every field is checked and a fresh narrow object is built
 * per kind; the parsed value is never returned, so nothing else in it rides
 * through.
 *
 * **Nothing here throws.** A missing or corrupt file, an unknown `kind`, a
 * value of the wrong type: each resolves to the default and appends a warning,
 * because a typo must never break the commit path or stop a vault opening.
 *
 * **Unknown top-level keys are ignored without a warning.** The local file
 * legitimately carries siblings this module knows nothing about (the reminder
 * watermark writes `reminders` there, `main/reminders/delivered-log.ts`).
 *
 * This module is pure and browser-safe (no fs). The main process reads the two
 * files off disk and hands their text to `resolveVaultSettings`, which reads
 * the plugins files beside them (`plugin-settings.ts`).
 */

import { parse as parseYaml } from 'yaml'
import type { PluginInfo, PluginSettings } from './plugins'
import {
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  resolvePluginSettings,
  type PluginValues,
} from './plugin-settings'

/** A pre-commit transform's name: kebab-case, and the key it is switched by
 *  in `hooks`, so there is no mapping table between them. Core's are
 *  `CORE_TRANSFORMS`; a plugin adds its own (`PluginInfo.transforms`). */
export type TransformName = string

/** How a transform is switched in the settings tab, and its default. */
export interface TransformToggle {
  name: TransformName
  label: string
  explanation: string
  default: boolean
}

/** Core's transforms, in the order a commit runs them, `relink` first because
 *  plugins' transforms run right after it (`knownTransforms`). */
export const CORE_TRANSFORMS: readonly TransformToggle[] = [
  {
    name: 'relink',
    label: 'Fix links when a file moves',
    explanation:
      'When git or the agent moves a file, rewrites the links pointing at it. Moves made in Holi fix their links already.',
    default: true,
  },
  {
    name: 'normalize-md',
    label: 'Tidy markdown',
    explanation:
      'Trailing spaces and blank lines at the end of a file, and a task’s fields in their usual order.',
    default: true,
  },
  {
    name: 'shrink-images',
    label: 'Keep images small',
    explanation:
      'Shrinks a large PNG or JPEG as it is committed, in place: at most 4K, and to 256 colours only where that cannot be seen. Every version of an image stays in the history, so it is kept small from the start.',
    default: true,
  },
  {
    name: 'memory-index',
    label: 'Keep the memory index current',
    explanation:
      'Rebuilds .holi/memory/index.md so what the vault knows stays listed in one place.',
    default: true,
  },
]

const TRANSFORM_NAME = /^[a-z][a-z0-9-]*$/

/** Could `value` name a transform? A name no transform in this build has is
 *  kept in the file and ignored, so a vault can carry a plugin's switch on a
 *  machine without that plugin. */
export const isTransformName = (value: string): boolean => TRANSFORM_NAME.test(value)

/** Answers for every core transform, and whatever other names the files
 *  switch. A plugin transform the files do not name runs as its own default
 *  says (`transformDefaults`). */
export type VaultHooks = Record<TransformName, boolean>

/** Each toggle's default, by name. */
export const transformDefaults = (toggles: readonly TransformToggle[]): VaultHooks =>
  Object.fromEntries(toggles.map((t) => [t.name, t.default]))

/** The transforms this build knows, in the order a commit runs them: `relink`,
 *  each installed plugin's, then the rest of core's (`vaultTransforms` in main).
 *  The settings tab lists them in this order, so it shows what runs when. */
export const knownTransforms = (
  plugins: readonly { transforms?: readonly TransformToggle[] }[],
): TransformToggle[] => {
  const [first, ...rest] = CORE_TRANSFORMS
  return [first!, ...plugins.flatMap((p) => p.transforms ?? []), ...rest]
}

/** What the app's appearance follows. `system` tracks `prefers-color-scheme`. */
export type ColorScheme = 'dark' | 'light' | 'system'

export const COLOR_SCHEMES: readonly ColorScheme[] = ['dark', 'light', 'system']

/** How much of the window's glass shows through (macOS): `clear` lets most of
 *  it through, `solid` none. Only the chrome's tint changes; nothing moves. */
export type WindowGlass = 'clear' | 'frosted' | 'solid'

export const WINDOW_GLASSES: readonly WindowGlass[] = ['clear', 'frosted', 'solid']

/**
 * The font the **notes editor** sets prose in. Code, frontmatter and the
 * plain/code editor are never affected — see `notesFontTheme`.
 *
 * **A name, never a CSS string.** Settings writes it to the local file, but a
 * vault may commit a default in `.holi/settings/app.yaml`, so in a shared
 * vault this value may have been written by somebody else; a `font-family` taken
 * from it verbatim would be arbitrary CSS crossing a trust boundary (the theme
 * whitelist argument). Three names resolve to three stacks this file owns, so
 * no sanitizer is needed.
 */
export type EditorFont = 'mono' | 'sans' | 'serif'

export const EDITOR_FONTS: readonly EditorFont[] = ['mono', 'sans', 'serif']

/** Where a task document's properties show: rows above the text, or a
 *  sidebar beside it. */
export type PropertiesLayout = 'inline' | 'sidebar'

/** How a note's tables are drawn: alternate rows banded, or lines between. */
export type TableStyle = 'banded' | 'lines'

/**
 * Which coding agent a new session runs (docs/features/agent-sessions.md,
 * Harnesses): one of this machine's agent harnesses, by its id. The built-in
 * ones are `claude`, `codex` and `pi`; a person adds others in Settings, so
 * whether an id names one is the agent's to check, on this machine.
 */
export type AgentProviderId = string

/** What an agent harness's id looks like: a short lowercase slug. */
export const AGENT_ID = /^[a-z][a-z0-9-]{1,31}$/

export const isAgentId = (value: unknown): value is AgentProviderId =>
  typeof value === 'string' && AGENT_ID.test(value)

/**
 * What each name means, and the only place it means anything.
 *
 * **System stacks, deliberately.** Holi bundles no web fonts for the editor, so
 * a family that is not installed would fall back silently and the setting would
 * appear to do nothing. Every family here ships with the OS or is a generic.
 */
export const EDITOR_FONT_STACKS: Readonly<Record<EditorFont, string>> = Object.freeze({
  mono: 'ui-monospace, "SF Mono", Menlo, monospace',
  sans: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  serif: 'ui-serif, Georgia, Cambria, "Times New Roman", serif',
})

/**
 * A setting both files answer apart: the vault's in `app.yaml`, this
 * machine's in `app.local.yaml`, each `null` where its file is silent.
 * Kept apart rather than merged, so either can be shown and reset, and the
 * vault's still answers when this machine's no longer can (a file deleted).
 */
export interface SettingLayers {
  vault: string | null
  user: string | null
}

/** The day's note as a front page: resolved when it opens, since its path
 *  changes every day. No tab has this key (`holi:` keys name a known view). */
export const DAILY_FRONT_PAGE = 'holi:daily'

/** What a view's key may look like in a file: text on one line, of a sane
 *  length. Whether it opens anything is the renderer's question. */
const isViewValue = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 1024 &&
  !/[\u0000-\u001f\u007f]/.test(value)

/** What `app.yaml` and `app.local.yaml` answer: core's own settings. */
export interface ResolvedAppSettings {
  agentInbox: boolean
  agentHistory: boolean
  agentMemory: boolean
  dailyNotes: boolean
  colorScheme: ColorScheme
  windowGlass: WindowGlass
  editorFont: EditorFont
  /** Where a task document's properties show. */
  propertiesLayout: PropertiesLayout
  /** How a note's tables are drawn. */
  tableStyle: TableStyle
  /** Space on an empty line opens an ask for a new agent session. */
  spaceAsksAgent: boolean
  /** The agent a new session runs unless the person picks another. */
  agentProvider: AgentProviderId
  /** The Holis' game plays behind the empty view (a New tab). */
  gridArcade: boolean
  /** An app in front folds the files sidebar to its rail. */
  /** Front page, the apps and the profile sit in a rail beside the sidebar
   *  rather than at its foot. */
  navigationRail: boolean
  /** Warn before closing an entry that contains a split view. */
  confirmCloseSplitTabs: boolean
  /** What the vault opens on, the vault's and this machine's apart. */
  frontPage: SettingLayers
  hooks: VaultHooks
  maxCommittedFileBytes: number
  /** Whether Holi brings a release's newer skills and hooks in when the vault
   *  opens, rather than offering them (docs/features/updates.md). */
  autoUpdateSkills: boolean
  /** Human-readable notes about dropped keys/values, surfaced so a typo is
   *  diagnosable rather than silent. Mirrors `ResolvedTheme.warnings`. */
  warnings: string[]
}

/** A vault's whole settings: core's from `app.yaml`, and the plugins'
 *  from `plugins.yaml` (`plugin-settings.ts`), with both files' warnings. */
export interface ResolvedVaultSettings extends ResolvedAppSettings {
  appSettingsLayers?: {
    committed: Partial<Record<VaultSettingKey, unknown>>
    local: Partial<Record<VaultSettingKey, unknown>>
    sources: Partial<Record<VaultSettingKey, SettingTarget | 'default'>>
    present: Record<SettingTarget, Partial<Record<VaultSettingKey, true | string[]>>>
  }
  /** Which plugins the vault declares, and which this machine turned off:
   *  `resolvePlugins` turns it into the set that runs. */
  plugins: PluginSettings
  /** Each known plugin's own settings, by plugin id then key. */
  pluginValues: PluginValues
}

/** The four settings files' text, each `null` when absent. */
export interface VaultSettingsTexts {
  app: string | null
  appLocal: string | null
  plugins: string | null
  pluginsLocal: string | null
}

/** Resolve all four files. `known` is the build's plugins, whose settings
 *  are read. Never throws. */
export function resolveVaultSettings(
  texts: VaultSettingsTexts,
  known: readonly PluginInfo[],
): ResolvedVaultSettings {
  const app = resolveAppSettings(texts.app, texts.appLocal)
  const plugins = resolvePluginSettings(texts.plugins, texts.pluginsLocal, known)
  return {
    ...app,
    appSettingsLayers: resolveAppSettingsLayers(texts.app, texts.appLocal),
    plugins: plugins.plugins,
    pluginValues: plugins.values,
    warnings: [...app.warnings, ...plugins.warnings],
  }
}

function resolveAppSettingsLayers(
  committedJson: string | null,
  localJson: string | null,
): NonNullable<ResolvedVaultSettings['appSettingsLayers']> {
  const files = [parseFile(committedJson), parseFile(localJson)] as const
  const answers: [Record<string, unknown>, Record<string, unknown>] = [{}, {}]
  const sources: Record<string, SettingTarget | 'default'> = {}

  for (const setting of VAULT_SETTINGS) {
    if (setting.type.kind === 'view') {
      for (const index of [0, 1] as const) {
        const value = readLayer(setting.key, files[index], [])
        if (value !== null) answers[index][setting.key] = value
      }
      sources[setting.key] =
        answers[1][setting.key] !== undefined
          ? 'local'
          : answers[0][setting.key] !== undefined
            ? 'committed'
            : 'default'
      continue
    }
    if (setting.type.kind === 'flags') {
      for (const index of [0, 1] as const) {
        const value = files[index][setting.key]
        if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
        const valid = Object.fromEntries(
          Object.entries(value).filter(
            ([name, answer]) => isTransformName(name) && typeof answer === 'boolean',
          ),
        )
        if (Object.keys(valid).length) answers[index][setting.key] = valid
      }
      sources[setting.key] =
        answers[1][setting.key] !== undefined
          ? 'local'
          : answers[0][setting.key] !== undefined
            ? 'committed'
            : 'default'
      continue
    }
    for (const index of [0, 1] as const) {
      const raw = files[index][setting.key]
      if (raw === undefined) continue
      const result = readValue(setting, raw)
      if (result.ok) answers[index][setting.key] = result.value
    }
    const selected = files[1][setting.key] !== undefined ? 1 : 0
    sources[setting.key] =
      answers[selected][setting.key] !== undefined
        ? selected === 1
          ? 'local'
          : 'committed'
        : 'default'
  }
  const presence = files.map((file) =>
    Object.fromEntries(
      VAULT_SETTINGS.filter((setting) => Object.hasOwn(file, setting.key)).map((setting) => {
        const value = file[setting.key]
        return [
          setting.key,
          setting.type.kind === 'flags' &&
          typeof value === 'object' &&
          value !== null &&
          !Array.isArray(value)
            ? Object.keys(value).filter(isTransformName)
            : true,
        ]
      }),
    ),
  )
  return {
    committed: answers[0],
    local: answers[1],
    sources,
    present: { committed: presence[0]!, local: presence[1]! },
  }
}

/**
 * Parse one file. Anything that is not a mapping reads as "no settings": a
 * half-written file must not stop a vault opening. YAML is a superset of JSON,
 * so this also reads a legacy `app.json` and the renderer's JSON patches.
 */
function parseFile(text: string | null): Record<string, unknown> {
  if (text === null || text.trim() === '') return {}
  try {
    const parsed: unknown = parseYaml(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** Pick the last file that mentions `key` at all, so an override is per key and
 *  a file that stays quiet about something inherits it. */
function pick(files: Record<string, unknown>[], key: string): unknown {
  let value: unknown
  for (const file of files) {
    if (key in file) value = file[key]
  }
  return value
}

/**
 * Resolve the committed + local settings files into one validated shape.
 *
 * Either argument may be `null` (file absent). Local is applied last so it wins
 * key by key. Never throws; every field is answered.
 *
 * **One loop over the schema**: a setting added to the list is read here
 * without this function being touched, by exactly the check that a write to
 * the same key has to pass.
 */
export function resolveAppSettings(
  committedJson: string | null,
  localJson: string | null,
): ResolvedAppSettings {
  // Order is the precedence: committed first, local last.
  const files = [parseFile(committedJson), parseFile(localJson)]
  const warnings: string[] = []
  const out: Record<string, unknown> = {}

  for (const setting of VAULT_SETTINGS) {
    if (setting.type.kind === 'flags') {
      out[setting.key] = mergeFlags(setting, files, warnings)
      continue
    }
    if (setting.type.kind === 'view') {
      const [vault, user] = files.map((file) => readLayer(setting.key, file, warnings))
      out[setting.key] = { vault: vault ?? null, user: user ?? null }
      continue
    }
    const raw = pick(files, setting.key)
    if (raw === undefined) {
      // A fresh object per read: the defaults are frozen and shared, and a
      // caller that mutated what it was handed would change every later read.
      out[setting.key] = clone(setting.default)
      continue
    }
    const read = readValue(setting, raw)
    if (read.ok) {
      out[setting.key] = read.value
    } else {
      warnings.push(
        `dropped "${setting.key}": expected ${read.expected}, got ${JSON.stringify(raw)}`,
      )
      out[setting.key] = clone(setting.default)
    }
  }

  return { ...(out as Omit<ResolvedAppSettings, 'warnings'>), warnings }
}

/** One file's answer for a `view` setting: its key, or null when it says
 *  nothing or something unreadable. */
function readLayer(key: string, file: Record<string, unknown>, warnings: string[]): string | null {
  if (!(key in file) || file[key] === null) return null
  if (isViewValue(file[key])) return file[key]
  warnings.push(`dropped "${key}": expected a view's key, got ${JSON.stringify(file[key])}`)
  return null
}

/** A default, detached from the frozen shared object. Only the flags block is
 *  an object, one level deep, so a shallow copy is enough. */
function clone(value: unknown): unknown {
  return typeof value === 'object' && value !== null ? { ...(value as object) } : value
}

// ─────────────────────────────────────────────────────────────────────────────
// What a vault is asked at birth
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Which of the two files a Settings row writes. Either file may hold any
 * setting: `app.yaml` the vault's value, `app.local.yaml` this machine's
 * override of it. The target only says where the row's answer goes.
 */
export type SettingTarget = 'committed' | 'local'

/** One option in a `choice`. `value` is whatever the key holds (a
 *  `ColorScheme` for `colorScheme`) and is written verbatim. */
export interface VaultSettingOption {
  value: unknown
  label: string
  hint?: string
}

/**
 * The shape of a choice: a switch, a pick-one, or a set of switches that read
 * as one decision.
 */
export type VaultSettingControl =
  | { kind: 'toggle' }
  | {
      kind: 'choice'
      options: readonly VaultSettingOption[]
    }
  | {
      kind: 'group'
      toggles: readonly { key: TransformName; label: string; explanation: string }[]
    }
  /** A switch per installed plugin, which only the renderer knows. */
  | { kind: 'plugins' }
  /** Something to open, from the vault's files and views. */
  | { kind: 'view' }

/** A key a setting in `app.yaml` can have: every setting the resolver answers, each
 *  with a row in the settings tab. A superset of what the ritual asks
 *  (`askedAtBirth`). */
export type VaultSettingKey =
  | 'agentInbox'
  | 'agentHistory'
  | 'agentMemory'
  | 'dailyNotes'
  | 'hooks'
  | 'colorScheme'
  | 'windowGlass'
  | 'editorFont'
  | 'propertiesLayout'
  | 'tableStyle'
  | 'spaceAsksAgent'
  | 'agentProvider'
  | 'gridArcade'
  | 'navigationRail'
  | 'confirmCloseSplitTabs'
  | 'frontPage'
  | 'maxCommittedFileBytes'
  | 'autoUpdateSkills'

export interface VaultSettingDescriptor {
  /** A key of `app.yaml`, or `plugins` for the plugins row, whose answer is
   *  written to `plugins.yaml` (`PLUGINS_DESCRIPTOR`). */
  key: VaultSettingKey | 'plugins'
  label: string
  explanation: string
  control: VaultSettingControl
  /** The setting's own default, never restated. */
  default: unknown
  target: SettingTarget
  /** See `VaultSetting.askedAtBirth`. */
  askedAtBirth: boolean
  /** See `VaultSetting.whereToChange`. */
  whereToChange: string
  /** See `VaultSetting.section`. */
  section: string
}

/**
 * The two files a setting can live in.
 *
 * Everything a person chooses about a vault lives in `.holi/settings/`. `app`
 * says what it holds: how the app behaves here, as opposed to how it looks
 * (`theme.css`) or what it labels things with (`icons.yaml`).
 *
 * Named here and imported everywhere, including by main and the renderer.
 */
export const SETTINGS_FILE = '.holi/settings/app.yaml'
export const SETTINGS_LOCAL_FILE = '.holi/settings/app.local.yaml'

const SETTINGS_FILE_HINT = `Change it any time in ${SETTINGS_FILE}`
const LOCAL_FILE_HINT = `Change it any time in ${SETTINGS_LOCAL_FILE}, which stays on this machine`

/**
 * What a setting's value IS: its validation and, because the two are the same
 * question, the options a control needs.
 *
 * **One field, not two.** A `type` and a separate `control` could disagree: a
 * boolean with a pick-one control, or a choice offering a value the validator
 * refuses. Here the kind decides the control (`toggle`, `choice`, `group`) and
 * the entry supplies only the labels, so that class of bug cannot be written.
 */
export type SettingType =
  | { kind: 'boolean' }
  /** Pick one of these values, and these are also the only legal ones. */
  | { kind: 'enum'; options: readonly VaultSettingOption[] }
  /**
   * A positive number. `options` are what the pane OFFERS, not the whole legal
   * range: a hand-edited file naming a size the pane does not list is a good
   * answer.
   */
  | { kind: 'number'; options: readonly VaultSettingOption[] }
  /**
   * A fixed set of named switches, merged **per flag** across the two files
   * rather than wholesale, so a local file naming one flag cannot silently
   * answer for the others.
   */
  | {
      kind: 'flags'
      flags: readonly { key: TransformName; label: string; explanation: string }[]
    }
  /**
   * An agent harness's id (`AGENT_ID`): one of `options`, the built-in ones,
   * or one this machine added, which the agent checks against its harnesses.
   */
  | { kind: 'agent'; options: readonly VaultSettingOption[] }
  /**
   * Something Holi opens: a tab's key as the shell keeps it
   * (docs/features/tabs-panes.md), or `DAILY_FRONT_PAGE`. **Answered per file,
   * not merged**: the resolved value is `SettingLayers`, and a write of `null`
   * removes the key from its file.
   */
  | { kind: 'view' }

/**
 * One setting, declared once.
 *
 * Everything about a setting lives here and everything else is derived: the
 * defaults object, the reader, the writer's validator, and the row the settings
 * tab renders.
 */
export interface VaultSetting {
  key: VaultSettingKey
  label: string
  explanation: string
  /** Validation and control in one, see `SettingType`. */
  type: SettingType
  /** The value this key holds when no file mentions it. */
  default: unknown
  target: SettingTarget
  /**
   * Whether the onboarding ritual asks this at a vault's birth, and the seed
   * therefore writes it.
   *
   * **Not every setting is a question for a stranger.** Every row in the ritual
   * is one more thing between somebody and their first note, so a preference
   * with a good default and no consequence at birth stays out of it. The
   * settings pane renders the whole list regardless.
   *
   * It also keeps a default a default: a value the seed does not write
   * can still be raised later for existing vaults.
   */
  askedAtBirth: boolean
  /** Where this lives once the ritual is over. Carried as **data** so a row
   *  structurally cannot ship without one. */
  whereToChange: string
  /**
   * Which section of the settings tab this row appears under. Carried here
   * rather than in a renderer registry, so adding a setting is adding one entry.
   *
   * A plain string, not a union of the section ids: the ids live in the
   * renderer. A renderer test asserts every value here names a real section.
   */
  section: string
}

/**
 * Every setting, in the order the settings tab and the onboarding step render
 * them, and the source the seed writes the settings files from.
 *
 * **One list, every reader.** Adding a setting is adding a row here. The ritual
 * and the seed read only the `askedAtBirth` subset.
 */
export const VAULT_SETTINGS: readonly VaultSetting[] = [
  {
    key: 'agentInbox',
    label: 'Inbox',
    explanation:
      'Collect agent notices and mentions. Sessions and native permission prompts remain available when off.',
    type: { kind: 'boolean' },
    default: true,
    target: 'committed',
    askedAtBirth: false,
    whereToChange: SETTINGS_FILE_HINT,
    section: 'general',
  },
  {
    key: 'agentHistory',
    label: 'History',
    explanation:
      'Show conversation and run history. Recording, saving and vault sync continue when off.',
    type: { kind: 'boolean' },
    default: true,
    target: 'committed',
    askedAtBirth: false,
    whereToChange: SETTINGS_FILE_HINT,
    section: 'general',
  },
  {
    key: 'agentMemory',
    label: 'Memory',
    explanation:
      'Use automatic agent memory overviews, indexing and cleanup. Existing memory files are kept when off.',
    type: { kind: 'boolean' },
    default: true,
    target: 'committed',
    askedAtBirth: false,
    whereToChange: SETTINGS_FILE_HINT,
    section: 'general',
  },

  {
    key: 'dailyNotes',
    label: 'Keep a daily note',
    // The shared-vault warning lives here: the answer is asked, never guessed
    // from the GitHub collaborator count (docs/features/daily-notes.md).
    explanation:
      'A fresh note each morning, with yesterday’s filed away automatically. In a vault you share, everyone writes the same file, which gets messy fast.',
    type: { kind: 'boolean' },
    default: true,
    target: 'committed',
    askedAtBirth: true,
    whereToChange: SETTINGS_FILE_HINT,
    section: 'general',
  },
  {
    key: 'hooks',
    label: 'Run on every commit',
    explanation:
      'In this order, each time your work is saved. None of them can stop a save; each fix lands in the same commit.',
    type: {
      kind: 'flags',
      // **Merged per flag across the two files, not wholesale**: a local file
      // naming one transform must not silently disable the others.
      // Core's; `vaultSettingDescriptors` adds the installed plugins'.
      flags: CORE_TRANSFORMS.map(({ name, label, explanation }) => ({
        key: name,
        label,
        explanation,
      })),
    },
    default: transformDefaults(CORE_TRANSFORMS),
    target: 'committed',
    askedAtBirth: true,
    whereToChange: SETTINGS_FILE_HINT,
    section: 'commits',
  },
  {
    key: 'maxCommittedFileBytes',
    label: 'Largest file to commit',
    // This is the vault's ONE veto: every other pre-commit transform lets the
    // commit through, but git history is permanent and push is automatic, so an
    // oversized blob committed once is published forever.
    explanation:
      'Anything bigger is left out of the commit and reported, rather than pushed to everyone. GitHub itself warns at 50 MB and refuses at 100.',
    type: {
      // **Any positive number is legal; the options are only what is OFFERED.**
      kind: 'number',
      options: [
        { value: 5 * 1024 * 1024, label: '5 MB' },
        { value: 10 * 1024 * 1024, label: '10 MB' },
        { value: 25 * 1024 * 1024, label: '25 MB' },
        { value: 100 * 1024 * 1024, label: '100 MB', hint: 'GitHub’s own hard limit' },
      ],
    },
    default: 10 * 1024 * 1024,
    target: 'committed',
    // **Not asked at birth:** a number written into every vault at
    // creation is a default that can never be raised for those vaults.
    askedAtBirth: false,
    whereToChange: SETTINGS_FILE_HINT,
    section: 'commits',
  },
  {
    key: 'colorScheme',
    label: 'Appearance',
    explanation: 'Light, dark, or whatever your Mac is set to.',
    type: {
      kind: 'enum',
      options: [
        { value: 'system', label: 'Match my system' },
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
      ],
    },
    default: 'system' as ColorScheme,
    // Machine-local: a teammate's committed choice
    // must not flip your app to light mode.
    target: 'local',
    askedAtBirth: true,
    whereToChange: LOCAL_FILE_HINT,
    section: 'appearance',
  },
  {
    key: 'windowGlass',
    label: 'Transparency',
    explanation: 'How much of the desktop shows through the window, on a Mac.',
    type: {
      kind: 'enum',
      options: [
        { value: 'clear', label: 'Clear' },
        { value: 'frosted', label: 'Frosted' },
        { value: 'solid', label: 'Solid' },
      ],
    },
    default: 'frosted' as WindowGlass,
    // Machine-local, like Appearance: how see-through your window is is
    // nobody else's business.
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'appearance',
  },
  {
    key: 'gridArcade',
    label: 'Arcade on the New tab',
    explanation:
      'The vault’s Holis play a small game behind an empty tab, filing papers in the outbox. Take control with the arrow keys.',
    type: { kind: 'boolean' },
    default: true,
    // Machine-local, like Appearance: a game in the background is one
    // person's taste, not the vault's.
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'appearance',
  },
  {
    key: 'navigationRail',
    label: 'Navigation in a rail',
    explanation:
      'Front page, the apps and your profile move from the foot of the sidebar into a rail beside it. Folding the sidebar leaves the rail.',
    type: { kind: 'boolean' },
    // On: the rail is Holi's layout; the foot is there for whoever prefers it.
    default: true,
    // Machine-local, like Appearance: how one person's window is laid out.
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'appearance',
  },
  {
    key: 'confirmCloseSplitTabs',
    label: 'Confirm before closing split tabs',
    explanation:
      'Ask before closing a tab entry that contains multiple views, including when closing other tabs or all tabs.',
    type: { kind: 'boolean' },
    default: true,
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'appearance',
  },
  {
    key: 'frontPage',
    label: 'Front page',
    explanation:
      'What the vault opens on: a note, a file, the daily note, the board or an app. Yours comes before the vault’s; with neither, it opens on a New tab.',
    type: { kind: 'view' },
    default: Object.freeze({ vault: null, user: null }),
    // A row writes the file it is asked to: the vault's default to the
    // committed one, yours to this one. An unaddressed write is yours.
    target: 'local',
    askedAtBirth: false,
    whereToChange: `The vault's in ${SETTINGS_FILE}, yours in ${SETTINGS_LOCAL_FILE}`,
    section: 'general',
  },
  {
    key: 'editorFont',
    label: 'Notes are set in',
    explanation:
      'Prose only. Code, frontmatter and the plain editor stay monospaced whatever this says.',
    type: {
      kind: 'enum',
      options: [
        { value: 'mono', label: 'Monospace' },
        { value: 'sans', label: 'Sans' },
        { value: 'serif', label: 'Serif' },
      ],
    },
    default: 'serif' as EditorFont,
    // How Holi looks for you: Settings writes your override to the local
    // file, over the vault's value in `app.yaml`.
    target: 'local',
    // Not asked at birth, deliberately: it has a good default and no
    // consequence at a vault's first moment.
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'editor',
  },
  {
    key: 'propertiesLayout',
    label: 'Properties sit',
    explanation:
      'Where a task’s fields show in its document: as rows above the text, or in a sidebar beside it.',
    type: {
      kind: 'enum',
      options: [
        { value: 'inline', label: 'Above the text' },
        { value: 'sidebar', label: 'In a sidebar' },
      ],
    },
    default: 'inline' as PropertiesLayout,
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'editor',
  },
  {
    key: 'tableStyle',
    label: 'Tables are drawn with',
    explanation: 'Bands of colour on alternate rows, or thin lines between them.',
    type: {
      kind: 'enum',
      options: [
        { value: 'banded', label: 'Bands' },
        { value: 'lines', label: 'Lines' },
      ],
    },
    default: 'banded' as TableStyle,
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'editor',
  },
  {
    key: 'spaceAsksAgent',
    label: 'Space on an empty line asks the agent',
    explanation:
      'Press Space on an empty line to write an ask for a new agent session, with the note and the line as context. Off, Space is only a space.',
    type: { kind: 'boolean' },
    default: true,
    // Machine-local: how one person's Space key behaves is not the vault's
    // decision, and a teammate turning it off must not turn it off for you.
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'editor',
  },
  {
    key: 'agentProvider',
    label: 'New sessions run',
    explanation:
      'The coding agent for new sessions, Holis, and automations. On Codex, Holis and automations run only once this machine lets Codex run unattended in the vault, in Settings.',
    type: {
      kind: 'agent',
      options: [
        { value: 'claude', label: 'Claude Code' },
        { value: 'codex', label: 'Codex' },
        { value: 'pi', label: 'Pi' },
      ],
    },
    default: 'claude' as AgentProviderId,
    // Machine-local: which agent is installed and signed in is this
    // machine's, not the vault's.
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'general',
  },
  {
    key: 'autoUpdateSkills',
    label: 'Update skills automatically',
    // Committed, so the whole team gets the same answer: a vault whose skills
    // move with Holi, or one whose skills move only when someone asks.
    explanation:
      'When this vault opens, bring in the newer skills and hooks a Holi release ships, merged with this vault’s own changes, and say what changed. Off, Holi offers them and waits for you.',
    type: { kind: 'boolean' },
    default: false,
    target: 'committed',
    askedAtBirth: false,
    whereToChange: SETTINGS_FILE_HINT,
    section: 'updates',
  },
]

/**
 * What a vault does when it says nothing.
 *
 * **Derived from `VAULT_SETTINGS`, not written out**, so a setting is one entry.
 * Typed by `ResolvedVaultSettings` rather than by inference, so consumers get
 * `ColorScheme` and not `unknown`.
 *
 * `memory-index` is on: it only ever rewrites `.holi/memory/index.md`, a file it
 * generated. The 10 MB cap is read by `main/vault/large-files.ts`; notes-vault
 * assets sit well under it, and GitHub warns at 50.
 */
export const VAULT_SETTING_DEFAULTS: Omit<ResolvedVaultSettings, 'warnings'> = Object.freeze({
  ...Object.fromEntries(VAULT_SETTINGS.map((s) => [s.key, s.default])),
  // Every plugin's own default: see `resolvePlugins`.
  plugins: Object.freeze({ vault: Object.freeze({}), localOff: Object.freeze([]) }),
  // Each plugin's declared defaults: see `pluginSettingValue`.
  pluginValues: Object.freeze({}),
}) as unknown as Omit<ResolvedVaultSettings, 'warnings'>

/**
 * The schema and the resolved shape must name exactly the same keys.
 *
 * A compile-time check in **both** directions, because each miss is silent in
 * its own way: a key in the interface that no entry declares resolves to
 * `undefined` at runtime, and an entry for a key the interface lacks is a
 * setting nothing can ever read.
 */
type _SchemaCoversSettings =
  Exclude<keyof ResolvedAppSettings, 'warnings'> extends VaultSettingKey
    ? VaultSettingKey extends Exclude<keyof ResolvedAppSettings, 'warnings'>
      ? true
      : ['schema declares a key ResolvedAppSettings does not have']
    : ['ResolvedAppSettings has a key no schema entry declares']
const _keysAgree: _SchemaCoversSettings = true
void _keysAgree

/**
 * The rows the settings tab and the onboarding act render.
 *
 * A **view** of the schema rather than a second list: `control` is computed
 * from `type`, so a control cannot offer a value its validator refuses.
 */
/**
 * The plugins row: not an `app.yaml` key, since which plugins run is written to
 * `plugins.yaml`, but a row on the settings tab's Plugins page like any other
 * setting, and an answer the ritual carries.
 */
export const PLUGINS_DESCRIPTOR: VaultSettingDescriptor = {
  key: 'plugins',
  label: 'Plugins',
  explanation:
    'What this vault runs beyond the core. Everyone who clones it gets the same plugins, and any of them can be turned off on one machine.',
  control: { kind: 'plugins' },
  default: VAULT_SETTING_DEFAULTS.plugins,
  // The vault declares them; the local file can only turn one off.
  target: 'committed',
  askedAtBirth: false,
  whereToChange: `Change it any time in ${PLUGINS_FILE}. Turn one off on this machine alone in ${PLUGINS_LOCAL_FILE}`,
  section: 'plugins',
}

export const VAULT_SETTING_DESCRIPTORS: readonly VaultSettingDescriptor[] = [
  ...VAULT_SETTINGS.map((s) => ({ ...s, control: controlFor(s.type) })),
  PLUGINS_DESCRIPTOR,
]

function controlFor(type: SettingType): VaultSettingControl {
  switch (type.kind) {
    case 'boolean':
      return { kind: 'toggle' }
    case 'flags':
      return { kind: 'group', toggles: type.flags }
    case 'view':
      return { kind: 'view' }
    // enum and number are both "pick one of these", and differ only in
    // what ELSE is legal, which is the validator's business, not the control's.
    default:
      return { kind: 'choice', options: type.options }
  }
}

/**
 * Read one untrusted value for one setting.
 *
 * **The single check the reader and the writer share**, so the file can never
 * hold a value the pane could not write, or the reverse.
 *
 * `flags` is absent here on purpose: it is the one kind whose answer depends on
 * the layers below it, so it is merged rather than validated in isolation. See
 * `mergeFlags`.
 */
function readValue(
  setting: VaultSetting,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; expected: string } {
  const type = setting.type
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
      return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? { ok: true, value }
        : { ok: false, expected: 'a positive number' }
    case 'flags':
      return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? { ok: true, value }
        : { ok: false, expected: 'an object' }
    case 'agent':
      return isAgentId(value)
        ? { ok: true, value }
        : { ok: false, expected: "an agent's id: lowercase letters, digits and dashes" }
    // `null` is a write's "unset": the key leaves its file.
    case 'view':
      return value === null || isViewValue(value)
        ? { ok: true, value }
        : { ok: false, expected: "a view's key" }
  }
}

/**
 * Merge a flags block across the layers, one flag at a time.
 *
 * A local file naming one transform must not silently disable the others, which
 * is what a whole-block override would do.
 */
function mergeFlags(
  setting: VaultSetting,
  files: Record<string, unknown>[],
  warnings: string[],
): Record<string, boolean> {
  const type = setting.type
  if (type.kind !== 'flags') return {}
  const out: Record<string, boolean> = { ...(setting.default as Record<string, boolean>) }
  for (const file of files) {
    if (!(setting.key in file)) continue
    const block = file[setting.key]
    if (typeof block !== 'object' || block === null || Array.isArray(block)) {
      warnings.push(`dropped "${setting.key}": expected an object, got ${JSON.stringify(block)}`)
      continue
    }
    // A name no transform here has is kept: it may be a plugin's this build
    // does not have, and the runner ignores it.
    for (const [name, value] of Object.entries(block as Record<string, unknown>)) {
      if (!isTransformName(name)) {
        warnings.push(`dropped "${setting.key}.${name}": not a transform name`)
      } else if (typeof value !== 'boolean') {
        warnings.push(
          `dropped "${setting.key}.${name}": expected true or false, got ${JSON.stringify(value)}`,
        )
      } else {
        out[name] = value
      }
    }
  }
  return out
}

/** The subset the ritual asks and the seed writes: see `askedAtBirth`. */
export const RITUAL_SETTING_DESCRIPTORS: readonly VaultSettingDescriptor[] =
  VAULT_SETTING_DESCRIPTORS.filter((d) => d.askedAtBirth)

/**
 * The descriptors with `known` as the transforms the `hooks` row switches:
 * what the settings tab and the onboarding act render, given the plugins
 * this build has (`knownTransforms`).
 */
export function vaultSettingDescriptors(
  known: readonly TransformToggle[],
): VaultSettingDescriptor[] {
  return VAULT_SETTING_DESCRIPTORS.map((d) =>
    d.control.kind !== 'group'
      ? d
      : {
          ...d,
          control: {
            kind: 'group',
            toggles: known.map(({ name, label, explanation }) => ({
              key: name,
              label,
              explanation,
            })),
          },
          default: transformDefaults(known),
        },
  )
}

/**
 * The settings a freshly created vault is born with, for one of the two files.
 *
 * Built from the descriptors rather than hand-written, so the file a vault is
 * seeded with and the questions it was asked cannot drift apart. Round-trips
 * through `resolveVaultSettings` to exactly `VAULT_SETTING_DEFAULTS`: a seeded
 * vault behaves identically to one with no settings files at all.
 */
export function seedSettings(target: SettingTarget): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  // The ritual's list, not every setting: a vault is born declaring the answers
  // it was asked for, and inherits the rest (see `askedAtBirth`).
  for (const d of RITUAL_SETTING_DESCRIPTORS) {
    if (d.target === target) out[d.key] = d.default
  }
  return out
}

/**
 * Read an untrusted object as a **patch**: only the keys it actually answered,
 * each validated, and nothing else.
 *
 * **Not `resolveVaultSettings`, and the difference matters.** A read *resolves*:
 * every key answered, defaults filled in. Writing that back would stamp defaults
 * over keys the user never touched, so a write carries only what was answered.
 *
 * **Asymmetric with the read on unknown keys, on purpose.** A read *tolerates*
 * siblings it does not own (`reminders` lives in the local file). A write must
 * not be able to *create* one, or this becomes a route for the renderer to put
 * arbitrary data into a committed, synced file. Existing siblings survive
 * because the caller merges the patch into the file it read.
 */
export function parseSettingsPatch(
  json: string | null,
  /** The transforms this build has (`knownTransforms`): a write may switch
   *  only those, though a read keeps any name it finds. */
  known: readonly TransformToggle[],
): {
  patch: Record<string, unknown>
  warnings: string[]
} {
  const raw = parseFile(json)
  const patch: Record<string, unknown> = {}
  const warnings: string[] = []

  for (const setting of VAULT_SETTINGS) {
    if (!(setting.key in raw)) continue
    const value = raw[setting.key]
    if (value === null) {
      patch[setting.key] = null
      continue
    }

    if (setting.type.kind === 'flags') {
      // Validated flag by flag, like the read, but NOT merged with anything: a
      // patch says only what it was told, and the caller merges it into the
      // file it read.
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        warnings.push(`refused "${setting.key}": ${JSON.stringify(value)}`)
        continue
      }
      const block: Record<string, boolean | null> = {}
      for (const [name, flag] of Object.entries(value as Record<string, unknown>)) {
        if (!known.some((t) => t.name === name))
          warnings.push(`refused unknown transform "${name}"`)
        else if (typeof flag !== 'boolean' && flag !== null)
          warnings.push(`refused "${setting.key}.${name}": ${JSON.stringify(flag)}`)
        else block[name] = flag
      }
      // A block that survived nothing is not written: `{}` would say nothing.
      if (Object.keys(block).length > 0) patch[setting.key] = block
      continue
    }

    const read = readValue(setting, value)
    if (read.ok) patch[setting.key] = read.value
    else warnings.push(`refused "${setting.key}": ${JSON.stringify(value)}`)
  }

  return { patch, warnings }
}

/**
 * Split the ritual's answers into one patch per file.
 *
 * Driven by each descriptor's `target`, never by a list of keys written out
 * here. An answer for a key no descriptor claims is dropped: the step can only
 * answer what it asked.
 */
export function splitAnswersByTarget(answers: Record<string, unknown>): {
  committed: Record<string, unknown>
  local: Record<string, unknown>
} {
  const committed: Record<string, unknown> = {}
  const local: Record<string, unknown> = {}
  for (const d of VAULT_SETTING_DESCRIPTORS) {
    if (!(d.key in answers)) continue
    const bucket = d.target === 'local' ? local : committed
    bucket[d.key] = answers[d.key]
  }
  return { committed, local }
}

/**
 * The mode a `colorScheme` setting actually resolves to, right now.
 *
 * `system` is a deferral to the OS, whose answer changes while the app runs.
 * Keeping this pure leaves the renderer only to report the OS preference and
 * re-ask when it changes.
 */
export function resolveColorMode(
  scheme: ColorScheme,
  systemPrefersDark: boolean,
): 'light' | 'dark' {
  if (scheme === 'system') return systemPrefersDark ? 'dark' : 'light'
  return scheme
}

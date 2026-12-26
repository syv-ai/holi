import { isMap, isScalar, parseDocument } from 'yaml'
import type { PluginInfo, PluginSettings } from './plugins'
import {
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  resolvePluginSettings,
  type PluginValues,
} from './plugin-settings'

export type TransformName = string

export interface TransformToggle {
  name: TransformName
  label: string
  explanation: string
  default: boolean
}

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

export const isTransformName = (value: string): boolean => TRANSFORM_NAME.test(value)

export type VaultHooks = Record<TransformName, boolean>

export const transformDefaults = (toggles: readonly TransformToggle[]): VaultHooks =>
  Object.fromEntries(toggles.map((t) => [t.name, t.default]))

export const knownTransforms = (
  plugins: readonly { transforms?: readonly TransformToggle[] }[],
): TransformToggle[] => {
  const [first, ...rest] = CORE_TRANSFORMS
  return [first!, ...plugins.flatMap((p) => p.transforms ?? []), ...rest]
}

export type ColorScheme = 'dark' | 'light' | 'system'

export const COLOR_SCHEMES: readonly ColorScheme[] = ['dark', 'light', 'system']

export type WindowGlass = 'clear' | 'frosted' | 'solid'

export const WINDOW_GLASSES: readonly WindowGlass[] = ['clear', 'frosted', 'solid']

export type EditorFont = 'mono' | 'sans' | 'serif'

export const EDITOR_FONTS: readonly EditorFont[] = ['mono', 'sans', 'serif']

export type PropertiesLayout = 'inline' | 'sidebar'

export type TableStyle = 'banded' | 'lines'

export type AgentProviderId = string

export const AGENT_ID = /^[a-z][a-z0-9-]{1,31}$/

export const isAgentId = (value: unknown): value is AgentProviderId =>
  typeof value === 'string' && AGENT_ID.test(value)

export const EDITOR_FONT_STACKS: Readonly<Record<EditorFont, string>> = Object.freeze({
  mono: 'ui-monospace, "SF Mono", Menlo, monospace',
  sans: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  serif: 'ui-serif, Georgia, Cambria, "Times New Roman", serif',
})

export interface SettingLayers {
  vault: string | null
  user: string | null
}

export const DAILY_FRONT_PAGE = 'holi:daily'

const isViewValue = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 1024 &&
  !/[\u0000-\u001f\u007f]/.test(value)

export interface ResolvedAppSettings {
  agentInbox: boolean
  agentHistory: boolean
  agentMemory: boolean
  dailyNotes: boolean
  colorScheme: ColorScheme
  windowGlass: WindowGlass
  editorFont: EditorFont

  propertiesLayout: PropertiesLayout

  tableStyle: TableStyle

  spaceAsksAgent: boolean

  agentProvider: AgentProviderId
  killAgentSessionWhenClosing: boolean

  newFilesStartLocal: boolean

  gridArcade: boolean

  navigationRail: boolean

  confirmCloseSplitTabs: boolean

  frontPage: SettingLayers
  hooks: VaultHooks
  maxCommittedFileBytes: number

  autoUpdateSkills: boolean

  warnings: string[]
  localFault?: LocalSettingsFault
  defaultAgentFault?: DefaultAgentFault
}

type SettingsReport = 'warnings' | 'localFault' | 'defaultAgentFault'

export interface ResolvedVaultSettings extends ResolvedAppSettings {
  appSettingsLayers?: {
    committed: Partial<Record<VaultSettingKey, unknown>>
    local: Partial<Record<VaultSettingKey, unknown>>
    sources: Partial<Record<VaultSettingKey, SettingTarget | 'default'>>
    present: Record<SettingTarget, Partial<Record<VaultSettingKey, true | string[]>>>
  }

  plugins: PluginSettings

  pluginValues: PluginValues
}

export const UNREADABLE_SETTINGS = Object.freeze({ unreadable: true as const })

type SettingsText = string | null | typeof UNREADABLE_SETTINGS

export interface VaultSettingsTexts {
  app: SettingsText
  appLocal: SettingsText
  plugins: string | null
  pluginsLocal: string | null
}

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
  committedJson: SettingsText,
  localJson: SettingsText,
): NonNullable<ResolvedVaultSettings['appSettingsLayers']> {
  const files = [parseAppFile(committedJson).data, parseAppFile(localJson).data] as const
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
      if (raw === undefined || (index === 0 && setting.personal === true)) continue
      const result = readValue(setting, raw)
      if (result.ok) answers[index][setting.key] = result.value
    }
    const selected = files[1][setting.key] !== undefined || setting.personal === true ? 1 : 0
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

export type LocalSettingsFault = 'unreadable' | 'newFilesStartLocal'

interface ParsedFile {
  data: Record<string, unknown>
  readable: boolean
}

export function isSettingsTextReadable(text: string): boolean {
  return parseFile(text).readable
}

function parseFile(text: SettingsText): ParsedFile {
  if (typeof text === 'object' && text !== null) return { data: {}, readable: false }
  if (text === null || text.trim() === '') return { data: {}, readable: true }
  try {
    const document = parseDocument(text)
    if (document.errors.length > 0) return { data: {}, readable: false }
    const { contents } = document
    const holdsNothing =
      contents === null || (isScalar(contents) && contents.value === null && contents.source === '')
    if (holdsNothing) return { data: {}, readable: true }
    if (!isMap(contents)) return { data: {}, readable: false }
    const parsed: unknown = document.toJS()
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? { data: parsed as Record<string, unknown>, readable: true }
      : { data: {}, readable: false }
  } catch {
    return { data: {}, readable: false }
  }
}

function parseAppFile(text: SettingsText): ParsedFile {
  const { data, readable } = parseFile(text)
  const { agentProvider, ...rest } = data
  return { data: agentProvider === null ? rest : data, readable }
}

export function localFaultMessage(fault: LocalSettingsFault): string {
  return fault === 'unreadable'
    ? `Holi cannot read ${SETTINGS_LOCAL_FILE}, so it does not know whether your new files start local. Correct the file by hand, or delete it, which resets every setting you overrode on this machine.`
    : `newFilesStartLocal in ${SETTINGS_LOCAL_FILE} is neither true nor false, so Holi does not know whether your new files start local. Flip “New files start local” in Settings, or correct the file.`
}

function localFaultOf(local: ParsedFile): LocalSettingsFault | undefined {
  if (!local.readable) return 'unreadable'
  const value = local.data.newFilesStartLocal
  return value === undefined || typeof value === 'boolean' ? undefined : 'newFilesStartLocal'
}

export interface DefaultAgentFault {
  file: typeof SETTINGS_FILE | typeof SETTINGS_LOCAL_FILE
  reason: 'unreadable' | 'invalid'
}

export function defaultAgentFaultMessage({ file, reason }: DefaultAgentFault): string {
  if (reason === 'invalid') {
    return `agentProvider in ${file} is not an agent’s id, so Holi does not know which agent is your default: choose one in Settings, General, Agents, or correct the file.`
  }
  return file === SETTINGS_LOCAL_FILE
    ? `Holi cannot read ${file}, so it does not know which agent is your default: correct the file by hand, or delete it, which resets every setting you overrode on this machine.`
    : `Holi cannot read ${file}, so it does not know which agent is the default in this vault: correct the file by hand, or choose your own default in Settings, General, Agents.`
}

function defaultAgentFaultOf(
  committed: ParsedFile,
  local: ParsedFile,
): DefaultAgentFault | undefined {
  for (const [file, { data, readable }] of [
    [SETTINGS_LOCAL_FILE, local],
    [SETTINGS_FILE, committed],
  ] as const) {
    if (!readable) return { file, reason: 'unreadable' }
    if (Object.hasOwn(data, 'agentProvider')) {
      return isAgentId(data.agentProvider) ? undefined : { file, reason: 'invalid' }
    }
  }
  return undefined
}

function pick(files: Record<string, unknown>[], key: string): unknown {
  let value: unknown
  for (const file of files) {
    if (key in file) value = file[key]
  }
  return value
}

export function resolveAppSettings(
  committedJson: SettingsText,
  localJson: SettingsText,
): ResolvedAppSettings {
  const local = parseAppFile(localJson)
  const committed = parseAppFile(committedJson)
  const files = [committed.data, local.data]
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
    const personal = setting.personal === true
    if (personal && setting.key in files[0]!) {
      warnings.push(`dropped "${setting.key}": each machine sets it in ${SETTINGS_LOCAL_FILE}`)
    }
    const raw = pick(personal ? files.slice(1) : files, setting.key)
    if (raw === undefined) {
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

  const fault = localFaultOf(local)
  const agentFault = defaultAgentFaultOf(committed, local)
  return {
    ...(out as Omit<ResolvedAppSettings, SettingsReport>),
    warnings,
    ...(fault === undefined ? {} : { localFault: fault }),
    ...(agentFault === undefined ? {} : { defaultAgentFault: agentFault }),
  }
}

function readLayer(key: string, file: Record<string, unknown>, warnings: string[]): string | null {
  if (!(key in file) || file[key] === null) return null
  if (isViewValue(file[key])) return file[key]
  warnings.push(`dropped "${key}": expected a view's key, got ${JSON.stringify(file[key])}`)
  return null
}

function clone(value: unknown): unknown {
  return typeof value === 'object' && value !== null ? { ...(value as object) } : value
}

export type SettingTarget = 'committed' | 'local'

export interface VaultSettingOption {
  value: unknown
  label: string
  hint?: string
}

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
  | { kind: 'plugins' }
  | { kind: 'view' }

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
  | 'killAgentSessionWhenClosing'
  | 'newFilesStartLocal'
  | 'gridArcade'
  | 'navigationRail'
  | 'confirmCloseSplitTabs'
  | 'frontPage'
  | 'maxCommittedFileBytes'
  | 'autoUpdateSkills'

export interface VaultSettingDescriptor {
  key: VaultSettingKey | 'plugins'
  label: string
  explanation: string
  control: VaultSettingControl

  default: unknown
  target: SettingTarget

  askedAtBirth: boolean

  whereToChange: string

  section: string
}

export const SETTINGS_FILE = '.holi/settings/app.yaml'
export const SETTINGS_LOCAL_FILE = '.holi/settings/app.local.yaml'

const SETTINGS_FILE_HINT = `Change it any time in ${SETTINGS_FILE}`
const LOCAL_FILE_HINT = `Change it any time in ${SETTINGS_LOCAL_FILE}, which stays on this machine`

export type SettingType =
  | { kind: 'boolean' }
  | { kind: 'enum'; options: readonly VaultSettingOption[] }
  | { kind: 'number'; options: readonly VaultSettingOption[] }
  | {
      kind: 'flags'
      flags: readonly { key: TransformName; label: string; explanation: string }[]
    }
  | { kind: 'agent'; options: readonly VaultSettingOption[] }
  | { kind: 'view' }

export interface VaultSetting {
  key: VaultSettingKey
  label: string
  explanation: string

  type: SettingType

  default: unknown
  target: SettingTarget

  personal?: true

  askedAtBirth: boolean

  whereToChange: string

  section: string
}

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

    explanation:
      'Anything bigger is left out of the commit and reported, rather than pushed to everyone. GitHub itself warns at 50 MB and refuses at 100.',
    type: {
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

    default: true,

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

    target: 'local',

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

    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'editor',
  },
  {
    key: 'killAgentSessionWhenClosing',
    label: 'Kill agent session when closing',
    explanation:
      'Closing an agent tab or the window stops its session. Background sessions without tabs are unaffected.',
    type: { kind: 'boolean' },
    default: false,
    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'general',
  },
  {
    key: 'newFilesStartLocal',
    label: 'New files start local',
    explanation:
      'A document you create in Holi, or a file you drop into the file tree, gets .local. in its name and stays on this machine until you share it from its menu there. The agent is asked to name the files it creates the same way, and it may not. Only this machine’s file answers it: a vault cannot turn it on for its members.',
    type: { kind: 'boolean' },
    default: false,
    target: 'local',
    personal: true,
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'general',
  },
  {
    key: 'agentProvider',
    label: 'New sessions run',
    explanation:
      "The coding agent for new sessions, Holis, and automations. On Codex, Holis and automations never ask you. In the vault a run writes only in the folders its rules name. With such a folder it can also write in this computer's temporary folders. It can read any file on this computer that you can.",
    type: {
      kind: 'agent',
      options: [
        { value: 'claude', label: 'Claude Code' },
        { value: 'codex', label: 'Codex' },
        { value: 'pi', label: 'Pi' },
      ],
    },
    default: 'claude' as AgentProviderId,

    target: 'local',
    askedAtBirth: false,
    whereToChange: LOCAL_FILE_HINT,
    section: 'general',
  },
  {
    key: 'autoUpdateSkills',
    label: 'Update skills automatically',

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

export const VAULT_SETTING_DEFAULTS: Omit<ResolvedVaultSettings, SettingsReport> = Object.freeze({
  ...Object.fromEntries(VAULT_SETTINGS.map((s) => [s.key, s.default])),

  plugins: Object.freeze({ vault: Object.freeze({}), localOff: Object.freeze([]) }),

  pluginValues: Object.freeze({}),
}) as unknown as Omit<ResolvedVaultSettings, SettingsReport>

type _SchemaCoversSettings =
  Exclude<keyof ResolvedAppSettings, SettingsReport> extends VaultSettingKey
    ? VaultSettingKey extends Exclude<keyof ResolvedAppSettings, SettingsReport>
      ? true
      : ['schema declares a key ResolvedAppSettings does not have']
    : ['ResolvedAppSettings has a key no schema entry declares']
const _keysAgree: _SchemaCoversSettings = true
void _keysAgree

export const PLUGINS_DESCRIPTOR: VaultSettingDescriptor = {
  key: 'plugins',
  label: 'Plugins',
  explanation:
    'What this vault runs beyond the core. Everyone who clones it gets the same plugins, and any of them can be turned off on one machine.',
  control: { kind: 'plugins' },
  default: VAULT_SETTING_DEFAULTS.plugins,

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

    default:
      return { kind: 'choice', options: type.options }
  }
}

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

    case 'view':
      return value === null || isViewValue(value)
        ? { ok: true, value }
        : { ok: false, expected: "a view's key" }
  }
}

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

export const RITUAL_SETTING_DESCRIPTORS: readonly VaultSettingDescriptor[] =
  VAULT_SETTING_DESCRIPTORS.filter((d) => d.askedAtBirth)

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

export function seedSettings(target: SettingTarget): Record<string, unknown> {
  const out: Record<string, unknown> = {}

  for (const d of RITUAL_SETTING_DESCRIPTORS) {
    if (d.target === target) out[d.key] = d.default
  }
  return out
}

export function parseSettingsPatch(
  json: string | null,

  known: readonly TransformToggle[],
  target: SettingTarget,
): {
  patch: Record<string, unknown>
  warnings: string[]
} {
  const raw = parseFile(json).data
  const patch: Record<string, unknown> = {}
  const warnings: string[] = []

  for (const setting of VAULT_SETTINGS) {
    if (!(setting.key in raw)) continue
    const value = raw[setting.key]
    if (value === null) {
      patch[setting.key] = null
      continue
    }
    if (target === 'committed' && setting.personal === true) {
      warnings.push(`refused "${setting.key}": each machine sets it in ${SETTINGS_LOCAL_FILE}`)
      continue
    }

    if (setting.type.kind === 'flags') {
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

      if (Object.keys(block).length > 0) patch[setting.key] = block
      continue
    }

    const read = readValue(setting, value)
    if (read.ok) patch[setting.key] = read.value
    else warnings.push(`refused "${setting.key}": ${JSON.stringify(value)}`)
  }

  return { patch, warnings }
}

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

export function resolveColorMode(
  scheme: ColorScheme,
  systemPrefersDark: boolean,
): 'light' | 'dark' {
  if (scheme === 'system') return systemPrefersDark ? 'dark' : 'light'
  return scheme
}

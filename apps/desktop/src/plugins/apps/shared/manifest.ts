import { isMap as isYamlMap, parse as parseYaml, parseDocument } from 'yaml'
import { isAppPrivatePath, vaultRelPath } from '@holi/shared'
import { isRecordId, type CollectionSchema } from './store'

export const APP_MANIFEST_FILE = 'app.yaml'

export interface AppManifest {
  description?: string
  collections?: Record<string, { schema?: CollectionSchema }>
  dangerouslyAllow?: AppAffordance[]
  allowReasons?: Partial<Record<AppAffordance, string>>
  env?: string[]
  archived?: boolean
  commands?: Record<string, AppCommandSpec>
}

interface AppCommandSpec {
  script: string
  description?: string
}

export const COMMAND_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/

function commandScript(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const path = raw.trim().replace(/^\.\//, '')
  try {
    vaultRelPath(path)
  } catch {
    return null
  }
  if (!/\.js$/i.test(path) || isAppPrivatePath(path)) return null
  return path
}

function parseCommands(raw: unknown): AppManifest['commands'] | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, AppCommandSpec> = {}
  for (const [name, spec] of Object.entries(raw)) {
    if (!COMMAND_NAME.test(name) || spec === null || typeof spec !== 'object') continue
    const { script, description } = spec as Record<string, unknown>
    const path = commandScript(script)
    if (path === null) continue
    out[name] =
      typeof description === 'string' && description.trim() !== ''
        ? { script: path, description: description.trim() }
        : { script: path }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export const ENV_NAME = /^[A-Z][A-Z0-9_]*$/

function parseEnv(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const names = raw.filter((n): n is string => typeof n === 'string' && ENV_NAME.test(n))
  return names.length > 0 ? [...new Set(names)] : undefined
}

/** @public */
export const MAX_ALLOW_REASON = 200

const APP_AFFORDANCES = ['mail', 'calendar'] as const

export type AppAffordance = (typeof APP_AFFORDANCES)[number]

const isAffordance = (v: unknown): v is AppAffordance =>
  (APP_AFFORDANCES as readonly unknown[]).includes(v)

function parseAffordances(raw: unknown): Pick<AppManifest, 'dangerouslyAllow' | 'allowReasons'> {
  if (Array.isArray(raw)) {
    const known = raw.filter(isAffordance)
    return known.length > 0 ? { dangerouslyAllow: [...new Set(known)] } : {}
  }
  if (raw === null || typeof raw !== 'object') return {}
  const allow: AppAffordance[] = []
  const reasons: Partial<Record<AppAffordance, string>> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!isAffordance(key)) continue
    allow.push(key)
    if (typeof value === 'string' && value.trim() !== '') {
      reasons[key] = value.trim().slice(0, MAX_ALLOW_REASON)
    }
  }
  if (allow.length === 0) return {}
  return Object.keys(reasons).length > 0
    ? { dangerouslyAllow: allow, allowReasons: reasons }
    : { dangerouslyAllow: allow }
}

const KNOWN_KEYS = ['description'] as const

function parseCollections(raw: unknown): AppManifest['collections'] | undefined {
  const isMap = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
  const entries: [string, unknown][] = Array.isArray(raw)
    ? raw.filter((n): n is string => typeof n === 'string').map((n) => [n, {}])
    : isMap(raw)
      ? Object.entries(raw)
      : []
  const out: NonNullable<AppManifest['collections']> = {}
  for (const [name, spec] of entries) {
    if (!isRecordId(name) || name === '__proto__') continue
    const schema = isMap(spec) ? spec.schema : undefined
    out[name] = isMap(schema) ? { schema: schema as CollectionSchema } : {}
  }
  return entries.length > 0 ? out : undefined
}

export function parseAppManifest(yaml: string): AppManifest | null {
  let raw: unknown
  try {
    raw = parseYaml(yaml)
  } catch {
    return {}
  }
  if (raw === null || raw === undefined) {
    return yaml.trim() === '' || isCommentOnly(yaml) ? {} : null
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return null

  const manifest: AppManifest = {}
  for (const key of KNOWN_KEYS) {
    const value = (raw as Record<string, unknown>)[key]
    if (typeof value === 'string') manifest[key] = value
  }
  const collections = parseCollections((raw as Record<string, unknown>).collections)
  if (collections !== undefined) manifest.collections = collections
  Object.assign(manifest, parseAffordances((raw as Record<string, unknown>)['dangerously-allow']))
  const env = parseEnv((raw as Record<string, unknown>).env)
  if (env !== undefined) manifest.env = env
  if ((raw as Record<string, unknown>).archived === true) manifest.archived = true
  const commands = parseCommands((raw as Record<string, unknown>).commands)
  if (commands !== undefined) manifest.commands = commands
  return manifest
}

export function appManifestText(description?: string): string {
  return [
    '# This app\u2019s manifest. It is what makes the app appear, so it is written',
    '# last. Every key is optional; a blank one is unused.',
    '',
    '# What the app is for, shown where apps are listed. Its name is the folder\u2019s.',
    `description:${description === undefined ? '' : ` ${JSON.stringify(description)}`}`,
    '',
    '# The collections holi.store(name) may use, each with an optional JSON Schema:',
    '#   items:',
    '#     schema: { type: object, required: [title], properties: { title: { type: string } } }',
    'collections:',
    '',
    `# One person\u2019s data this app reads, approved by each person before it runs:`,
    `# any of ${APP_AFFORDANCES.join(', ')}. As a map, each with a reason the approval shows:`,
    '#   { calendar: To show your next meeting }',
    'dangerously-allow:',
    '',
    '# The secrets holi.env(name) may read, by name, from the vault\u2019s .env:',
    '#   [OPENAI_API_KEY]',
    'env:',
    '',
    '# The slash commands it adds to notes, each a script that calls holi.command(fn):',
    '#   uppercase: { script: commands/uppercase.js, description: Uppercase the selection }',
    'commands:',
    '',
  ].join('\n')
}

function isCommentOnly(yaml: string): boolean {
  return yaml.split('\n').every((line) => line.trim() === '' || line.trim().startsWith('#'))
}

export function setManifestArchived(yaml: string, archived: boolean): string | null {
  if (yaml.trim() === '' || isCommentOnly(yaml)) {
    if (!archived) return yaml
    const lead = yaml === '' || yaml.endsWith('\n') ? yaml : `${yaml}\n`
    return `${lead}archived: true\n`
  }
  const doc = parseDocument(yaml)
  if (doc.errors.length > 0 || !isYamlMap(doc.contents)) return null
  if (archived) doc.set('archived', true)
  else doc.delete('archived')
  return doc.toString()
}

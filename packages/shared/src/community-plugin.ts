import { PLUGINS_FILE, PLUGINS_LOCAL_FILE } from './plugin-settings'
import { isPluginId } from './plugins'
import type { FileMeta } from './types'

export const PLUGIN_MANIFEST_FILE = 'holi-plugin.json'

export function isPluginPath(value: unknown): value is string {
  return value === '' || isPluginId(value)
}

export function pluginManifestPath(path: string): string {
  return path === '' ? PLUGIN_MANIFEST_FILE : `${path}/${PLUGIN_MANIFEST_FILE}`
}

export function releaseTag(path: string, version: string): string {
  return path === '' ? `v${version}` : `${path}-v${version}`
}

export function parseReleaseTag(tag: string): { path: string; version: string } | null {
  const m = RELEASE_TAG.exec(tag)
  if (m === null) return null
  const path = m[1] ?? ''
  return isPluginPath(path) ? { path, version: m[2]! } : null
}

export const PLUGIN_PINS_DIR = '.holi/plugins'

export function communityPluginsSignature(files: readonly FileMeta[]): string {
  return files
    .filter(
      (f) =>
        f.path.startsWith(`${PLUGIN_PINS_DIR}/`) ||
        f.path === PLUGINS_FILE ||
        f.path === PLUGINS_LOCAL_FILE ||
        f.path === '.holi/settings/app.yaml' ||
        f.path === '.holi/settings/app.local.yaml',
    )
    .map((f) => `${f.path}@${f.updatedAt}`)
    .join('|')
}

export function pluginPinPath(id: string): string {
  return `${PLUGIN_PINS_DIR}/${id}/manifest.json`
}

export const COMMAND_PLACEHOLDERS = ['{file}', '{vault}', '{port}'] as const

export interface PluginManifest {
  id: string
  name: string
  version: string
  description?: string
  minHoliVersion?: string
  opens: string[]
  folder?: { suffix: string; entry: string; create?: { label: string; template: string } }
  setup?: string[]
  serve?: string[]
  apps?: string[]
  ignore?: string[]
  skills?: string[]
  bin?: Record<string, string>
  check?: PluginCheck
  cli?: PluginCli
  sidebar?: {
    label: string
    icon: string
    serve: string[]
    background?: boolean
    shortcut?: string
  }
  agent?: { allow: string[] }
}

export interface PluginCli {
  run: string[]
  verbs: Record<string, string>
}

export interface PluginCheck {
  run: string[]
  hint: string
}

export const CHECK_HINT_MAX = 200

const VERB_NAME = /^[a-z][a-z0-9-]*$/

const isOneLine = (text: unknown, max: number): text is string =>
  typeof text === 'string' && text.trim() !== '' && !/\p{Cc}/u.test(text) && text.length <= max

export const PLUGIN_COMMANDS_DIR = '.holi/state/commands.local.d'

const RESERVED_COMMANDS = ['holi']

const COMMAND_NAME = /^[a-z0-9][a-z0-9._-]*$/

export function isCommandName(name: unknown): name is string {
  return typeof name === 'string' && COMMAND_NAME.test(name) && !RESERVED_COMMANDS.includes(name)
}

export interface PluginPin extends PluginManifest {
  repo: string
  path: string
  commit: string
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; problems: string[] }

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const RELEASE_TAG = /^(?:([a-z][a-z0-9-]*)-)?v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/
const BASENAME = /^[^/\\*?[\]{}]+$/
const EXTENSION = /^\*\.[A-Za-z0-9][A-Za-z0-9.-]*$/
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/
const COMMIT = /^[0-9a-f]{40}$/
const FOLDER_SUFFIX = /^\.[a-z0-9][a-z0-9-]*$/
const APP_FOLDER = /(^|\/)[^/]+\.app$/
const PLACEHOLDER = /\{[^}]*\}/g

export function isRepoName(value: unknown): value is string {
  return typeof value === 'string' && REPO.test(value) && !value.endsWith('.git')
}

export function isCommunityPluginId(id: unknown, firstPartyIds: Iterable<string>): id is string {
  if (!isPluginId(id)) return false
  for (const taken of firstPartyIds) if (taken === id) return false
  return true
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === 'string')

function commandProblems(
  field: string,
  argv: unknown,
  required: readonly string[],
  allowed: readonly string[] = COMMAND_PLACEHOLDERS,
): string[] {
  if (!isStringList(argv) || argv.length === 0 || argv.some((s) => s.length === 0))
    return [`${field} must be a non-empty list of arguments`]
  const problems: string[] = []
  if (argv.length === 1 && /\s/.test(argv[0]!))
    problems.push(`${field} is an argv, not a shell string: split "${argv[0]}" into its arguments`)
  for (const arg of argv)
    for (const found of arg.match(PLACEHOLDER) ?? [])
      if (!allowed.includes(found))
        problems.push(`${field} uses ${found}; Holi fills in only ${allowed.join(', ')} here`)
  for (const placeholder of required)
    if (!argv.some((arg) => arg.includes(placeholder)))
      problems.push(`${field} must pass ${placeholder}`)
  return problems
}

function isPluginRelativePath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\')) return false
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

export function parsePluginManifest(json: unknown, path = ''): Parsed<PluginManifest> {
  if (!isRecord(json)) return { ok: false, problems: ['the manifest must be a JSON object'] }
  const problems: string[] = []
  const {
    id,
    name,
    version,
    description,
    minHoliVersion,
    setup,
    serve,
    ignore,
    skills,
    folder,
    apps,
    bin,
    check,
    cli,
    sidebar,
    agent,
  } = json
  const opens = json.opens ?? []

  if (!isPluginId(id)) problems.push('id must be kebab-case, starting with a letter')
  else if (path !== '' && id !== path)
    problems.push(`a plugin in the folder ${path}/ must have the id ${path}`)
  if (typeof name !== 'string' || name.trim() === '')
    problems.push('name must be a non-empty string')
  if (typeof version !== 'string' || !SEMVER.test(version))
    problems.push('version must be semver, like 1.2.0')
  if (description !== undefined && typeof description !== 'string')
    problems.push('description must be a string')
  if (
    minHoliVersion !== undefined &&
    (typeof minHoliVersion !== 'string' || !SEMVER.test(minHoliVersion))
  )
    problems.push('minHoliVersion must be semver')
  if (!isStringList(opens)) problems.push('opens must be a list of file names')
  else
    for (const pattern of opens)
      if (!BASENAME.test(pattern) && !EXTENSION.test(pattern))
        problems.push(`opens: "${pattern}" is neither a file name nor *.extension`)
  if (folder !== undefined) {
    const f = isRecord(folder) ? folder : {}
    if (typeof f.suffix !== 'string' || !FOLDER_SUFFIX.test(f.suffix))
      problems.push('folder.suffix must be a name ending such as .deck')
    if (typeof f.entry !== 'string' || !BASENAME.test(f.entry))
      problems.push('folder.entry must be a file name, such as slides.md')
    if (f.create !== undefined) {
      const action = isRecord(f.create) ? f.create : {}
      if (!isOneLine(action.label, 80))
        problems.push('folder.create.label must be a non-empty one-line label')
      if (
        typeof action.template !== 'string' ||
        !isPluginRelativePath(action.template) ||
        /[:\0]/.test(action.template)
      )
        problems.push('folder.create.template must name a file inside the plugin')
      if (
        typeof f.entry === 'string' &&
        (f.entry.startsWith('.') || !isPluginRelativePath(f.entry) || /[:\0]/.test(f.entry))
      )
        problems.push('folder.entry must be a safe file name')
    }
  }
  const opensSomething = (isStringList(opens) && opens.length > 0) || folder !== undefined
  if (
    apps !== undefined &&
    (!isStringList(apps) || apps.some((p) => !isPluginRelativePath(p) || !APP_FOLDER.test(p)))
  )
    problems.push(
      'apps must be a list of folders inside the plugin ending in .app, like apps/Notes.app',
    )
  if (
    !opensSomething &&
    apps === undefined &&
    skills === undefined &&
    bin === undefined &&
    cli === undefined &&
    sidebar === undefined
  )
    problems.push(
      'the plugin must do something: list opens, give a folder, or ship apps, skills or commands',
    )
  if (setup !== undefined) problems.push(...commandProblems('setup', setup, []))
  const sidebarIcons = new Set([
    'plug',
    'rss',
    'newspaper',
    'book-open',
    'layout-dashboard',
    'globe',
    'inbox',
    'calendar',
    'mail',
    'bookmark',
    'music',
    'chart-no-axes-combined',
  ])
  if (sidebar !== undefined) {
    const value = isRecord(sidebar) ? sidebar : {}
    if (value.background !== undefined && typeof value.background !== 'boolean')
      problems.push('sidebar.background must be a boolean')
    if (value.shortcut !== undefined && typeof value.shortcut !== 'string')
      problems.push('sidebar.shortcut must be a string')
    if (!isOneLine(value.label, 80))
      problems.push('sidebar.label must be a non-empty one-line label')
    if (
      value.icon !== undefined &&
      (typeof value.icon !== 'string' || !sidebarIcons.has(value.icon))
    )
      problems.push('sidebar.icon must be a supported bundled icon')
    if (
      !isStringList(value.serve) ||
      value.serve.length === 0 ||
      value.serve.some((arg) =>
        (arg.match(PLACEHOLDER) ?? []).some((found) => !['{vault}', '{port}'].includes(found)),
      )
    )
      problems.push('sidebar.serve must be a non-empty argv using only {vault} and {port}')
    else if (!value.serve.some((arg) => arg.includes('{port}')))
      problems.push('sidebar.serve must pass {port}')
  }
  if (agent !== undefined) {
    const value = isRecord(agent) ? agent : {}
    if (!isStringList(value.allow) || value.allow.some((rule) => !isOneLine(rule, 200)))
      problems.push('agent.allow must be a list of one-line rules')
  }

  if (opensSomething || serve !== undefined)
    problems.push(...commandProblems('serve', serve, ['{port}']))
  if (
    ignore !== undefined &&
    (!isStringList(ignore) || ignore.some((l) => l.trim() === '' || l.includes('\n')))
  )
    problems.push('ignore must be a list of single .gitignore lines')
  if (
    skills !== undefined &&
    (!isStringList(skills) || skills.some((p) => !isPluginRelativePath(p)))
  )
    problems.push('skills must be a list of folders inside the plugin, like skills/prezzi')
  if (bin !== undefined) {
    if (!isRecord(bin) || Object.keys(bin).length === 0)
      problems.push(
        'bin must map command names to files in the plugin, like {"dashctl": "bin/dashctl"}',
      )
    else
      for (const [name, file] of Object.entries(bin)) {
        if (!isCommandName(name))
          problems.push(
            name === 'holi'
              ? "bin: holi is Holi's own command"
              : `bin: "${name}" is not a command name (lowercase letters, digits, . _ -)`,
          )
        if (typeof file !== 'string' || !isPluginRelativePath(file))
          problems.push(`bin: ${name} must name a file inside the plugin, like bin/${name}`)
      }
  }

  if (check !== undefined) {
    if (!isRecord(check))
      problems.push('check must be an object, like {"run": ["tool", "version"], "hint": "..."}')
    else {
      problems.push(...commandProblems('check.run', check.run, [], ['{vault}']))
      if (!isOneLine(check.hint, CHECK_HINT_MAX))
        problems.push(`check.hint must be one line of text, at most ${CHECK_HINT_MAX} characters`)
    }
  }

  if (cli !== undefined) {
    if (!isRecord(cli))
      problems.push(
        'cli must be an object, like {"run": ["node", "bin/cli.mjs"], "verbs": {"book": "Book a room"}}',
      )
    else {
      problems.push(...commandProblems('cli.run', cli.run, [], ['{vault}']))
      const verbs = cli.verbs
      if (!isRecord(verbs) || Object.keys(verbs).length === 0)
        problems.push(
          'cli.verbs must map verb names to one line each, like {"book": "Book a room"}',
        )
      else
        for (const [verb, summary] of Object.entries(verbs)) {
          if (!VERB_NAME.test(verb))
            problems.push(`cli.verbs: "${verb}" is not a verb (lowercase words joined by -)`)
          if (!isOneLine(summary, CHECK_HINT_MAX))
            problems.push(
              `cli.verbs: ${verb} must say what it does in one line, at most ${CHECK_HINT_MAX} characters`,
            )
        }
    }
  }

  if (problems.length > 0) return { ok: false, problems }
  const manifest: PluginManifest = {
    id: id as string,
    name: name as string,
    version: version as string,
    opens: opens as string[],
  }
  if (serve !== undefined) manifest.serve = serve as string[]
  if (apps !== undefined) manifest.apps = apps as string[]
  if (description !== undefined) manifest.description = description as string
  if (minHoliVersion !== undefined) manifest.minHoliVersion = minHoliVersion as string
  if (setup !== undefined) manifest.setup = setup as string[]
  if (ignore !== undefined) manifest.ignore = ignore as string[]
  if (skills !== undefined) manifest.skills = skills as string[]
  if (bin !== undefined) manifest.bin = { ...(bin as Record<string, string>) }
  if (check !== undefined) {
    const c = check as { run: string[]; hint: string }
    manifest.check = { run: [...c.run], hint: c.hint.trim() }
  }
  if (sidebar !== undefined) {
    const value = sidebar as {
      label: string
      icon?: string
      serve: string[]
      background?: boolean
      shortcut?: string
    }
    manifest.sidebar = {
      label: value.label.trim(),
      icon: value.icon ?? 'plug',
      serve: [...value.serve],
      ...(value.background === undefined ? {} : { background: value.background }),
      ...(value.shortcut === undefined ? {} : { shortcut: value.shortcut }),
    }
  }
  if (agent !== undefined) {
    const value = agent as { allow: string[] }
    manifest.agent = { allow: [...value.allow] }
  }
  if (cli !== undefined) {
    const c = cli as { run: string[]; verbs: Record<string, string> }
    manifest.cli = {
      run: [...c.run],
      verbs: Object.fromEntries(Object.entries(c.verbs).map(([v, s]) => [v, s.trim()])),
    }
  }
  if (folder !== undefined) {
    const f = folder as NonNullable<PluginManifest['folder']>
    manifest.folder = { suffix: f.suffix, entry: f.entry }
    if (f.create)
      manifest.folder.create = { label: f.create.label.trim(), template: f.create.template }
  }
  return { ok: true, value: manifest }
}

export function parsePluginPin(json: unknown): Parsed<PluginPin> {
  const record = isRecord(json) ? json : {}
  const path = isPluginPath(record.path) ? record.path : ''
  const manifest = parsePluginManifest(json, path)
  const problems = manifest.ok ? [] : [...manifest.problems]
  if (!isRepoName(record.repo)) problems.push('repo must be owner/repo')
  if (!isPluginPath(record.path))
    problems.push("path must be '' for the repository's root or the plugin's folder")
  if (typeof record.commit !== 'string' || !COMMIT.test(record.commit))
    problems.push('commit must be a full 40-character commit')
  if (!manifest.ok || problems.length > 0) return { ok: false, problems }
  return {
    ok: true,
    value: {
      ...manifest.value,
      repo: record.repo as string,
      path,
      commit: record.commit as string,
    },
  }
}

export function pluginServerOrigin(port: number): string {
  return `http://localhost:${port}`
}

type PluginFiles = { opens: string[]; folder?: { suffix: string; entry: string } }

export function isPluginFolder(manifest: Pick<PluginFiles, 'folder'>, path: string): boolean {
  if (manifest.folder === undefined) return false
  const base = path.slice(path.lastIndexOf('/') + 1)
  const { suffix } = manifest.folder
  return base.length > suffix.length && base.endsWith(suffix)
}

export function servedFile(manifest: PluginFiles, path: string): string | null {
  if (isPluginFolder(manifest, path)) return `${path}/${manifest.folder!.entry}`
  return opensPath(manifest, path) ? path : null
}

export function opensPath(manifest: Pick<PluginManifest, 'opens'>, path: string): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1)
  return manifest.opens.some((pattern) =>
    pattern.startsWith('*.')
      ? base.length > pattern.length - 1 && base.endsWith(pattern.slice(1))
      : base === pattern,
  )
}

export function openedTypes(manifest: PluginFiles): string[] {
  return [
    ...manifest.opens.filter((name) => name.startsWith('*.')).map((name) => name.slice(2)),
    ...(manifest.folder === undefined ? [] : [manifest.folder.suffix.slice(1)]),
  ]
}

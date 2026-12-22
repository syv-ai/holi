import { Document, parse as parseYaml, parseDocument } from 'yaml'
import { HOLIS_SURFACE_DIR } from './path-safety'

export const HOLIS_DIR = HOLIS_SURFACE_DIR

export const HOLI_FILE = 'holi.yaml'
export const SOUL_FILE = 'SOUL.md'

export const SOUL_SEED = `# Soul

## Standing instructions

- (Add anything it should always keep in mind.)
`

export const HOLI_MASCOTS = [
  'captain',
  'strategist',
  'skipper',
  'spy',
  'professor',
  'operator',
  'starter',
  'scout',
  'champion',
  'benchmarker',
] as const
export type HoliMascot = (typeof HOLI_MASCOTS)[number]

export const HOLI_MASCOT_LABELS: Record<HoliMascot, string> = {
  captain: 'Captain',
  strategist: 'Strategist',
  skipper: 'Skipper',
  spy: 'Spy',
  professor: 'Professor',
  operator: 'Operator',
  starter: 'Starter',
  scout: 'Scout',
  champion: 'Champion',
  benchmarker: 'Benchmarker',
}

export const LEGACY_HOLI_MASCOTS: Readonly<Record<string, HoliMascot>> = {
  invader: 'spy',
  ghost: 'strategist',
  robot: 'operator',
  cat: 'scout',
  skull: 'benchmarker',
  crab: 'skipper',
  mushroom: 'starter',
  rocket: 'captain',
  dino: 'professor',
  frog: 'champion',
}

export function holiMascotOf(value: unknown): HoliMascot | undefined {
  if (typeof value !== 'string') return undefined
  if ((HOLI_MASCOTS as readonly string[]).includes(value)) return value as HoliMascot
  return Object.hasOwn(LEGACY_HOLI_MASCOTS, value) ? LEGACY_HOLI_MASCOTS[value] : undefined
}

export const DEFAULT_HOLI_COLOUR = '#8f8f94'

export const HOLI_COLOURS = [
  '#a5a1ff',
  '#7ee0b5',
  '#f0b46a',
  '#f28fb1',
  '#7cc4f2',
  '#d6c36b',
] as const

export interface HoliDef {
  id: string
  name: string
  mascot: HoliMascot
  color: string
  description: string
  model?: string
  accepts: string[]
  allow: string[]
  instructions: string
  folder: boolean
  unknownKeys: string[]
}

export type HoliParse = { ok: true; def: HoliDef } | { ok: false; error: string }

const HOLI_ID = '[a-z0-9][a-z0-9-]{0,47}'
const ID_RE = new RegExp(`^${HOLI_ID}$`)

const MEMORY_VERBS = ['remember', 'revise', 'forget', 'recall', 'search']
const UNBOUND_REPORT_RULE = 'Bash(holi holis report:*)'
const RULE_ID = new RegExp(` (${HOLI_ID}):\\*\\)$`)

const runRule = (verb: string, id: string): string => `Bash(holi holis ${verb} ${id}:*)`

export const holiMemoryRules = (id: string): string[] =>
  MEMORY_VERBS.map((verb) => runRule(verb, id))

export const holiReportRule = (id: string): string => runRule('report', id)

export function isHoliRunRule(rule: string): boolean {
  if (rule === UNBOUND_REPORT_RULE) return true
  const id = RULE_ID.exec(rule)?.[1]
  return id !== undefined && [...holiMemoryRules(id), holiReportRule(id)].includes(rule)
}
const MODEL_RE = /^[A-Za-z0-9][\w.:[\]-]*(?:\/[A-Za-z0-9][\w.:[\]-]*)?$/
const COLOR_RE = /^#[0-9a-f]{6}$/i

const HOLI_KEYS = new Set([
  'name',
  'mascot',
  'color',
  'description',
  'model',
  'accepts',
  'allow',
  'instructions',
])

const PERMISSION_KEY = /permission|bypass|skip|danger|dontask|yolo/i

const BARE_WRITE = /^(?:Edit|Write|MultiEdit)(?:\(\s*(?:\*\*?(?:\/\*\*?)*)?\s*\))?$/

export function holiRuleError(rule: string): string | null {
  if (rule.trim() === '' || /[\n\r]/.test(rule)) {
    return '`allow` holds one permission rule per item, as text'
  }
  if (BARE_WRITE.test(rule.trim())) {
    return `\`${rule.trim()}\` lets a run write anywhere, its own instructions included. Name the folders it writes: \`Edit(tilbud/**)\`.`
  }
  return null
}

export function isHoliFilePath(path: string): boolean {
  if (!path.startsWith(`${HOLIS_DIR}/`)) return false
  const rest = path.slice(HOLIS_DIR.length + 1)
  const parts = rest.split('/')
  if (parts.length === 2) return parts[0] !== '' && parts[1] === HOLI_FILE
  return parts.length === 1 && rest.endsWith('.yaml') && rest !== '.yaml'
}

export function isHoliFolderFile(path: string): boolean {
  return path.endsWith(`/${HOLI_FILE}`) && isHoliFilePath(path)
}

export function holiIdOf(path: string): string {
  if (isHoliFolderFile(path)) {
    const dir = path.slice(0, -HOLI_FILE.length - 1)
    return dir.slice(dir.lastIndexOf('/') + 1)
  }
  const base = path.slice(path.lastIndexOf('/') + 1)
  return base.replace(/\.yaml$/, '').replace(/\.local$/, '')
}

export const holiFolder = (id: string): string => `${HOLIS_DIR}/${id}`

export function holiSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

function pick<T>(list: readonly T[], seed: string): T {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 131 + seed.charCodeAt(i)) >>> 0
  return list[hash % list.length]!
}

export function parseHoliFile(text: string, path: string): HoliParse {
  const id = holiIdOf(path)
  if (!ID_RE.test(id)) {
    return { ok: false, error: 'the file name must be lowercase letters, digits and dashes' }
  }
  let raw: unknown
  try {
    raw = parseYaml(text)
  } catch (err) {
    return { ok: false, error: `it is not YAML: ${(err as Error).message}` }
  }
  if (raw === null || raw === undefined) return { ok: false, error: 'it is empty' }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'it is not a map of settings' }
  }
  const f = raw as Record<string, unknown>

  const asking = Object.keys(f).find((k) => PERMISSION_KEY.test(k))
  if (asking !== undefined) {
    return {
      ok: false,
      error: `\`${asking}\`: a Holi runs with Claude Code's own prompts. \`allow\` names what it may do without asking; nothing turns the prompts off.`,
    }
  }

  const rawName = f['name']
  if (rawName !== undefined && (typeof rawName !== 'string' || rawName.trim() === '')) {
    return { ok: false, error: '`name` must be text' }
  }
  const rawMascot = f['mascot']
  const mascot = holiMascotOf(rawMascot)
  if (rawMascot !== undefined && mascot === undefined) {
    return { ok: false, error: `\`mascot\` is one of ${HOLI_MASCOTS.join(', ')}` }
  }
  const rawColor = f['color']
  if (rawColor !== undefined && (typeof rawColor !== 'string' || !COLOR_RE.test(rawColor))) {
    return { ok: false, error: '`color` must be a quoted `#rrggbb`' }
  }
  const rawDescription = f['description']
  if (rawDescription !== undefined && typeof rawDescription !== 'string') {
    return { ok: false, error: '`description` must be text' }
  }
  const rawModel = f['model']
  if (rawModel !== undefined && (typeof rawModel !== 'string' || !MODEL_RE.test(rawModel))) {
    return { ok: false, error: '`model` must be a model name like `sonnet` or `provider/model-id`' }
  }
  if (f['cron'] !== undefined || f['at'] !== undefined) {
    return {
      ok: false,
      error:
        'a Holi runs on a clock through an automation: take `cron` and `at` out, and make an automation in the Agents view that this Holi carries out.',
    }
  }
  const rawAccepts = f['accepts'] ?? []
  const acceptsList = typeof rawAccepts === 'string' ? [rawAccepts] : rawAccepts
  if (
    !Array.isArray(acceptsList) ||
    acceptsList.some((g) => typeof g !== 'string' || g.trim() === '')
  ) {
    return { ok: false, error: '`accepts` is a list of vault paths, like `kunder/**/*.md`' }
  }
  const accepts = (acceptsList as string[]).map((g) => g.trim())

  const rawAllow = f['allow'] ?? []
  if (!Array.isArray(rawAllow)) return { ok: false, error: '`allow` must be a list of rules' }
  const allow: string[] = []
  for (const rule of rawAllow) {
    if (typeof rule !== 'string') {
      return { ok: false, error: '`allow` holds one permission rule per item, as text' }
    }
    const refused = holiRuleError(rule)
    if (refused !== null) return { ok: false, error: refused }
    allow.push(rule.trim())
  }
  const folder = isHoliFolderFile(path)
  const rawInstructions = f['instructions']
  if (rawInstructions !== undefined && typeof rawInstructions !== 'string') {
    return { ok: false, error: '`instructions` must be text' }
  }
  const instructions = typeof rawInstructions === 'string' ? rawInstructions.trim() : ''
  if (!folder && instructions === '') {
    return { ok: false, error: '`instructions` (what a run carries out) is empty' }
  }

  return {
    ok: true,
    def: {
      id,
      name: typeof rawName === 'string' ? rawName.trim() : id,
      mascot: mascot ?? pick(HOLI_MASCOTS, id),
      color: typeof rawColor === 'string' ? rawColor.toLowerCase() : pick(HOLI_COLOURS, id),
      description: typeof rawDescription === 'string' ? rawDescription.trim() : '',
      ...(typeof rawModel === 'string' ? { model: rawModel } : {}),
      accepts,
      allow,
      instructions,
      folder,
      unknownKeys: Object.keys(f).filter((k) => !HOLI_KEYS.has(k)),
    },
  }
}

export function holiAccepts(def: HoliDef, path: string): boolean {
  return def.accepts.length === 0 || def.accepts.some((g) => globToRegExp(g).test(path))
}

export function globToRegExp(glob: string): RegExp {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        out += '(?:.*/)?'
        i += 2
      } else {
        out += '.*'
        i += 1
      }
    } else if (c === '*') out += '[^/]*'
    else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}

export function holiSoul(def: HoliDef, soulText: string | null): string {
  const text = def.folder ? (soulText ?? '') : def.instructions
  return text.replace(/[ \t]+$/gm, '').trim()
}

export function holiApprovalText(def: HoliDef, soul: string): string {
  return JSON.stringify({
    instructions: soul,
    model: def.model ?? null,
    allow: def.allow,
    accepts: def.accepts,
  })
}

export interface HoliDraft {
  name: string
  mascot?: HoliMascot
  color?: string
  description?: string
  model?: string
  accepts?: string[]
  allow?: string[]
  soul?: string
}

export function serializeHoliFile(draft: HoliDraft): string {
  const fm: Record<string, unknown> = { name: draft.name.trim() }
  if (draft.mascot !== undefined) fm['mascot'] = draft.mascot
  if (draft.color !== undefined) fm['color'] = draft.color
  if (draft.description?.trim()) fm['description'] = draft.description.trim()
  if (draft.model?.trim()) fm['model'] = draft.model.trim()
  if (draft.accepts !== undefined && draft.accepts.length > 0) fm['accepts'] = draft.accepts
  if (draft.allow !== undefined && draft.allow.length > 0) fm['allow'] = draft.allow
  return new Document(fm).toString({ lineWidth: 0 })
}

export function soulText(instructions?: string): string {
  const text = instructions?.trim() ?? ''
  if (text === '') return SOUL_SEED
  return `# Soul\n\n## Standing instructions\n\n${text}\n`
}

export function editHoliText(text: string, edits: Record<string, unknown>): string {
  const doc = parseDocument(text)
  for (const [key, value] of Object.entries(edits)) {
    if (value === undefined) doc.delete(key)
    else doc.set(key, value)
  }
  return doc.toString({ lineWidth: 0 })
}

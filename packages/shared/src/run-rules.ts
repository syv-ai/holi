import {
  AGENT_INSTRUCTION_NAMES,
  HOLIS_SURFACE_DIR,
  MEMORY_DIR,
  SCHEDULES_SURFACE_DIR,
} from './path-safety'
import { breaksOrReordersText } from './untrusted'

export const RUN_WRITE_TOOLS: readonly string[] = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
const SHELL_TOOLS: readonly string[] = ['Bash', 'PowerShell', 'Monitor']
const CHECKED_TOOLS = new Map(
  [...RUN_WRITE_TOOLS, ...SHELL_TOOLS].map((tool) => [tool.toLowerCase(), tool]),
)

const RUN_RULE_MAX_LENGTH = 1000

export const RUN_PERMISSIONS = ['asking', 'guarded', 'unguarded'] as const
export type RunPermissions = (typeof RUN_PERMISSIONS)[number]

export const RUN_ASK_RULES: readonly string[] = [
  'AGENTS.md',
  'AGENTS.override.md',
  'CLAUDE.md',
  'CLAUDE.local.md',
  'MEMORY.md',
  'USER.local.md',
  '.mcp.json',
  '.claude/**',
  `${MEMORY_DIR}/**`,
  `${HOLIS_SURFACE_DIR}/**`,
  `${SCHEDULES_SURFACE_DIR}/**`,
  '.holi/settings/**',
].map((path) => `Edit(${path})`)

const TOOL_NAME = /^[A-Za-z_][\w.-]*$/
const MCP_TOOL_GLOB = /^mcp__[A-Za-z0-9.-]+(?:_[A-Za-z0-9.-]+)*__[\w.*-]+$/
export const RULE_WILDCARD = /[*?[\]{}]/
const FILE_NAME = /^[\p{L}\p{N}][^.]*\../u

const EXAMPLE = '`Edit(tilbud/**)`'
const ONE_PER_ITEM = '`allow` holds one permission rule per item, as text'

type Parts = { tool: string; spec?: string }

function ruleParts(rule: string): Parts | string {
  const open = rule.indexOf('(')
  if (open === -1) {
    return TOOL_NAME.test(rule) || MCP_TOOL_GLOB.test(rule)
      ? { tool: rule }
      : `\`${rule}\` is not a tool's name. Write one rule per item, as \`Read\` or ${EXAMPLE}.`
  }
  const tool = rule.slice(0, open)
  if (!TOOL_NAME.test(tool)) {
    return `\`${tool}\` is not a tool's name. Write one rule per item, as \`Read\` or ${EXAMPLE}.`
  }
  if (rule.includes('(', open + 1)) {
    return 'Use only one pair of parentheses. An agent may read nested parentheses as separate rules.'
  }
  const close = rule.indexOf(')', open + 1)
  if (close === -1) {
    return `\`${rule}\` has parentheses that do not pair up, so Holi cannot tell where the rule ends.`
  }
  return close === rule.length - 1
    ? { tool, spec: rule.slice(open + 1, close).trim() }
    : `\`${rule}\` goes on after its closing parenthesis. Write one rule per item.`
}

const fold = (name: string): string => name.toUpperCase().toLowerCase()

function writeRuleError(rule: string, spec: string | undefined): string | null {
  if (spec === undefined || spec === '') {
    return `\`${rule}\` lets a run write anywhere, its own instructions included. Name the folders it writes: ${EXAMPLE}.`
  }
  if (spec.includes('\\')) {
    return `\`${rule}\` holds a backslash, which Holi cannot read in a path. Write the path from a folder in the vault, with \`/\` between folders: ${EXAMPLE}.`
  }
  const anchored = spec.startsWith('/')
  const segments = spec.replace(/^\.?\//, '').split('/')
  const [first, ...rest] = segments as [string, ...string[]]
  if (first === '~' || /^[A-Za-z]:/.test(first) || (anchored && first === '')) {
    return `\`${rule}\` names a place outside the vault. Name a folder in the vault: ${EXAMPLE}.`
  }
  if (segments.some((segment) => segment === '' || segment === '.')) {
    return `\`${rule}\` has an empty step in its path: a doubled or trailing \`/\`, or a \`.\` between two. Write each folder once, as ${EXAMPLE}.`
  }
  if (segments.includes('..')) {
    return `\`${rule}\` steps out of a folder with \`..\`. Write the path from the top of the vault: ${EXAMPLE}.`
  }
  const hidden = segments.find((segment) => segment.startsWith('.'))
  if (hidden !== undefined) {
    return `\`${rule}\` names \`${hidden}\`, which begins with a dot. A rule cannot name a hidden file or folder.`
  }
  const instructions = segments.find((segment) => AGENT_INSTRUCTION_NAMES.includes(fold(segment)))
  if (instructions !== undefined) {
    return `\`${rule}\` names \`${instructions}\`, a file agents read as instructions. A rule cannot name one.`
  }
  const glued = segments.find((segment) => segment.includes('**') && segment !== '**')
  if (glued !== undefined) {
    return `\`${rule}\` has \`**\` joined to other text in \`${glued}\`. \`**\` stands alone between two \`/\`, and each item holds one path.`
  }
  if (first === '**') {
    return rest.length === 1 && FILE_NAME.test(rest[0]!) && !RULE_WILDCARD.test(rest[0]!)
      ? null
      : `\`${rule}\` reaches every folder. After \`**/\` use one literal file name, as \`Edit(**/journal.md)\`; to write files by pattern, name the folder instead, as ${EXAMPLE}.`
  }
  if (RULE_WILDCARD.test(first) || first.startsWith('!')) {
    return `\`${rule}\` begins with \`${first}\`. The first folder is written out in full, without a wildcard: ${EXAMPLE}.`
  }
  if (rest.length === 0 && !anchored) {
    return `\`${rule}\` matches \`${first}\` in every folder. Write \`Edit(/${first})\` for the one at the top of the vault, or \`Edit(${first}/**)\` for a folder and what it holds.`
  }
  return null
}

export const isRunWriteRule = (rule: string): boolean =>
  RUN_WRITE_TOOLS.includes(rule.trim().split('(', 1)[0]!)

export interface WriteRule {
  rule: string
  tool: string
  spec: string
}

type WriteCheck = (write: WriteRule) => string | null | undefined

export function writeRuleOf(raw: string): WriteRule | null {
  const rule = raw.trim()
  const parts = ruleParts(rule)
  if (typeof parts === 'string' || !RUN_WRITE_TOOLS.includes(parts.tool)) return null
  return { rule, tool: parts.tool, spec: parts.spec ?? '' }
}

function ruleError(raw: string, checkFirst?: WriteCheck): string | null {
  if (raw.length > RUN_RULE_MAX_LENGTH) {
    return `A permission rule is at most ${RUN_RULE_MAX_LENGTH} characters.`
  }
  const rule = raw.trim()
  if (rule === '' || /[\n\r]/.test(rule)) return ONE_PER_ITEM
  if (breaksOrReordersText(rule)) {
    return 'A permission rule holds a character that breaks its line or reorders its text. Write the rule without it.'
  }
  const parts = ruleParts(rule)
  if (typeof parts === 'string') return parts
  const known = CHECKED_TOOLS.get(parts.tool.toLowerCase())
  if (known === undefined) return null
  if (known !== parts.tool) {
    return `\`${parts.tool}\` is not a tool's name as agents spell it. Write \`${known}\`.`
  }
  if (RUN_WRITE_TOOLS.includes(known)) {
    const checked = checkFirst?.({ rule, tool: known, spec: parts.spec ?? '' })
    return checked === undefined ? writeRuleError(rule, parts.spec) : checked
  }
  if (parts.spec === undefined || !/^[^*:]/.test(parts.spec)) {
    return `\`${rule}\` lets a run start any command, and a command can write any file. Name the command: \`Bash(holi tasks list:*)\`.`
  }
  return null
}

export const runRuleError = (raw: string): string | null => ruleError(raw)

export function runRuleReasonText(reason: string): string {
  return reason.replace(/`/g, '')
}

export type AllowList = { ok: true; allow: string[] } | { ok: false; error: string }

export function readAllowList(raw: unknown, checkFirst?: WriteCheck): AllowList {
  const list = raw ?? []
  if (!Array.isArray(list)) return { ok: false, error: '`allow` must be a list of rules' }
  const allow: string[] = []
  for (const rule of list) {
    if (typeof rule !== 'string') return { ok: false, error: ONE_PER_ITEM }
    const error = ruleError(rule, checkFirst)
    if (error !== null) return { ok: false, error }
    allow.push(rule.trim())
  }
  return { ok: true, allow }
}

import { AGENT_INSTRUCTION_NAMES } from './path-safety'

export const RUN_WRITE_TOOLS: readonly string[] = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
const SHELL_TOOLS: readonly string[] = ['Bash', 'PowerShell', 'Monitor']
const CHECKED_TOOLS = new Map(
  [...RUN_WRITE_TOOLS, ...SHELL_TOOLS].map((tool) => [tool.toLowerCase(), tool]),
)

const RUN_RULE_MAX_LENGTH = 1000

const TOOL_NAME = /^[A-Za-z_][\w.-]*$/
const MCP_TOOL_GLOB = /^mcp__[A-Za-z0-9.-]+(?:_[A-Za-z0-9.-]+)*__[\w.*-]+$/
const GLOB = /[*?[\]{}]/
const FILE_NAME = /^[^*?[\]{}!.][^.]*\../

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
  let depth = 0
  for (let at = open; at < rule.length; at++) {
    if (rule[at] === '(') depth++
    else if (rule[at] === ')' && --depth === 0) {
      return at === rule.length - 1
        ? { tool, spec: rule.slice(open + 1, -1).trim() }
        : `\`${rule}\` goes on after its closing parenthesis. Write one rule per item.`
    }
  }
  return `\`${rule}\` has parentheses that do not pair up, so Holi cannot tell where the rule ends.`
}

function writeRuleError(rule: string, spec: string | undefined): string | null {
  const anywhere = `\`${rule}\` lets a run write anywhere, its own instructions included. Name the folders it writes: ${EXAMPLE}.`
  if (spec === undefined) return anywhere
  if (spec.includes('\\')) {
    return `\`${rule}\` holds a backslash, which Holi cannot read in a path. Write it with \`/\` between folders: ${EXAMPLE}.`
  }
  if (spec === '~' || spec.startsWith('~/') || spec.startsWith('//')) {
    return `\`${rule}\` names a place outside the vault. Name a folder in the vault: ${EXAMPLE}.`
  }
  const anchored = spec.startsWith('/')
  const segments = spec
    .replace(/^\.?\//, '')
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
  const hidden = segments.find((segment) => segment.startsWith('.'))
  if (hidden !== undefined) {
    return `\`${rule}\` names \`${hidden}\`, which begins with a dot. A rule cannot name a hidden file or folder.`
  }
  const instructions = segments.find((segment) =>
    AGENT_INSTRUCTION_NAMES.includes(segment.toLowerCase()),
  )
  if (instructions !== undefined) {
    return `\`${rule}\` names \`${instructions}\`, a file agents read as instructions. A rule cannot name one.`
  }
  const [first, ...rest] = segments
  if (first === undefined || segments.every((segment) => /^\*+$/.test(segment))) return anywhere
  if (first === '**' && rest.length === 1 && FILE_NAME.test(rest[0]!)) return null
  if (GLOB.test(first) || first.startsWith('!')) {
    return `\`${rule}\` does not begin with a folder's name. Begin with the folder a run writes, as ${EXAMPLE}, or write \`**/\` and one file name, as \`Edit(**/journal.md)\`.`
  }
  if (rest.length === 0 && !anchored) {
    return `\`${rule}\` matches \`${first}\` in every folder. Write \`Edit(${first}/**)\` for a folder, \`Edit(/${first})\` for the one at the top of the vault, or \`Edit(**/name.md)\` for a file by its name wherever it lies.`
  }
  return null
}

export function runRuleError(raw: string): string | null {
  if (raw.length > RUN_RULE_MAX_LENGTH) {
    return `A permission rule is at most ${RUN_RULE_MAX_LENGTH} characters.`
  }
  const rule = raw.trim()
  if (rule === '' || /[\n\r]/.test(rule)) return ONE_PER_ITEM
  const parts = ruleParts(rule)
  if (typeof parts === 'string') return parts
  const known = CHECKED_TOOLS.get(parts.tool.toLowerCase())
  if (known === undefined) return null
  if (known !== parts.tool) {
    return `\`${parts.tool}\` is not a tool's name as agents spell it. Write \`${known}\`.`
  }
  if (RUN_WRITE_TOOLS.includes(known)) return writeRuleError(rule, parts.spec)
  if (parts.spec === undefined || !/^[^*:]/.test(parts.spec)) {
    return `\`${rule}\` lets a run start any command, and a command can write any file. Name the command: \`Bash(holi tasks list:*)\`.`
  }
  return null
}

export function readAllowList(
  raw: unknown,
): { ok: true; allow: string[] } | { ok: false; error: string } {
  const list = raw ?? []
  if (!Array.isArray(list)) return { ok: false, error: '`allow` must be a list of rules' }
  const allow: string[] = []
  for (const rule of list) {
    if (typeof rule !== 'string') return { ok: false, error: ONE_PER_ITEM }
    const error = runRuleError(rule)
    if (error !== null) return { ok: false, error }
    allow.push(rule.trim())
  }
  return { ok: true, allow }
}

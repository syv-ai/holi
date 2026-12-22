import {
  AGENT_INSTRUCTION_NAMES,
  AGENT_SURFACE_DIRS,
  AGENT_SURFACE_FILES,
  MACHINE_STATE_DIR,
} from './path-safety'

export const RUN_WRITE_TOOLS: readonly string[] = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
const SHELL_TOOLS: readonly string[] = ['Bash', 'PowerShell', 'Monitor']
const CHECKED_TOOLS = new Map(
  [...RUN_WRITE_TOOLS, ...SHELL_TOOLS].map((tool) => [tool.toLowerCase(), tool]),
)

const TOOL_NAME = /^[A-Za-z_][\w.-]*$/
const MCP_TOOL_GLOB = /^mcp__[A-Za-z0-9.-]+(?:_[A-Za-z0-9.-]+)*__[\w.*-]+$/
const GLOB_START = /^[*?[{]/
const LITERAL_START = /^[^*?[\]{}!]/
const HIDDEN = /(?:^|[{,])\.|^\[[^\]]*\.[^\]]*\]/

const CLAUDE_DIR_NAMES = [
  'skills',
  'hooks',
  'commands',
  'agents',
  'rules',
  'settings.json',
  'settings.local.json',
]

const INSTRUCTION_NAMES = new Set([...AGENT_INSTRUCTION_NAMES, 'claude.local.md'])

const FLOATING_NAMES = new Set(
  [
    ...AGENT_SURFACE_FILES,
    'AGENTS.override.md',
    ...[...AGENT_SURFACE_DIRS, MACHINE_STATE_DIR, '.holi/settings'].flatMap((dir) =>
      dir.split('/').slice(1),
    ),
    ...CLAUDE_DIR_NAMES,
  ].map((name) => name.toLowerCase()),
)

const EXAMPLE = '`Edit(tilbud/**)`'

function ruleParts(rule: string): { tool: string; spec?: string } | null {
  const open = rule.indexOf('(')
  if (open === -1) {
    return TOOL_NAME.test(rule) || MCP_TOOL_GLOB.test(rule) ? { tool: rule } : null
  }
  const tool = rule.slice(0, open)
  if (!TOOL_NAME.test(tool)) return null
  let depth = 0
  for (let at = open; at < rule.length; at++) {
    if (rule[at] === '(') depth++
    else if (rule[at] === ')' && --depth === 0) {
      return at === rule.length - 1 ? { tool, spec: rule.slice(open + 1, -1).trim() } : null
    }
  }
  return null
}

function writeRuleError(rule: string, spec: string | undefined): string | null {
  const anywhere = `\`${rule}\` lets a run write anywhere, its own instructions included. Name the folders it writes: ${EXAMPLE}.`
  if (spec === undefined || spec === '') return anywhere
  if (spec.includes('\\')) {
    return `\`${rule}\` holds a backslash, which Holi cannot read in a path. Write it with \`/\` between folders: ${EXAMPLE}.`
  }
  const path = spec.replace(/^\.?\//, '')
  const written = path.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (spec.startsWith('~') || path.startsWith('/') || written.includes('..')) {
    return `\`${rule}\` names a place outside the vault. Name a folder in the vault: ${EXAMPLE}.`
  }
  const hidden = written.find((segment) => HIDDEN.test(segment))
  if (hidden !== undefined) {
    return `\`${rule}\` names \`${hidden}\`, a hidden file or folder. Those hold what tells later runs what to do, and no rule may approve writing them ahead of time.`
  }
  const segments = written.map((segment) => segment.toLowerCase())
  const floats = segments.length === 1 || GLOB_START.test(segments[0]!)
  const at = segments.findIndex(
    (segment) => INSTRUCTION_NAMES.has(segment) || (floats && FLOATING_NAMES.has(segment)),
  )
  if (at !== -1) {
    return INSTRUCTION_NAMES.has(segments[at]!)
      ? `\`${rule}\` names \`${written[at]}\`, a file agents read as instructions wherever it lies. No rule may approve writing one ahead of time.`
      : `\`${rule}\` matches \`${written[at]}\` in any folder, the ones under \`.holi/\` and \`.claude/\` included. Begin the rule with the folder it is in: ${EXAMPLE}.`
  }
  return segments.some((segment) => LITERAL_START.test(segment)) ? null : anywhere
}

export function runRuleError(raw: string): string | null {
  const rule = raw.trim()
  if (rule === '' || /[\n\r]/.test(rule)) {
    return '`allow` holds one permission rule per item, as text'
  }
  const parts = ruleParts(rule)
  if (parts === null) {
    return `\`${rule}\` is not one permission rule. Write one per item, as \`Read\` or ${EXAMPLE}, with nothing after the closing parenthesis.`
  }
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

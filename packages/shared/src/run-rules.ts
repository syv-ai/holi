import { AGENT_SURFACE_DIRS, AGENT_SURFACE_FILES, MACHINE_STATE_DIR } from './path-safety'

const WRITE_TOOLS = new Set(['edit', 'write', 'multiedit', 'notebookedit'])
const SHELL_TOOLS = new Set(['bash', 'powershell'])

const TOOL_NAME = /^[A-Za-z_][\w.-]*$/
const MCP_SERVER_TOOLS = /^mcp__[\w.-]+?__\*$/
const GLOB = /[*?[\]{}]/
const NAMED = /^[^*?[\]{}!.]+(?:$|\.)/

const RUN_PROTECTED_FILES: readonly string[] = [
  ...AGENT_SURFACE_FILES,
  'CLAUDE.local.md',
  'AGENTS.override.md',
  '.mcp.json',
]

const RUN_PROTECTED_DIRS: readonly string[] = [
  ...AGENT_SURFACE_DIRS,
  MACHINE_STATE_DIR,
  '.holi/settings',
  '.codex',
  '.pi',
  '.agents',
  '.git',
]

const anchored = (path: string): string => (path.includes('/') ? `/${path}` : path)

export const RUN_DENY_RULES: readonly string[] = [
  ...RUN_PROTECTED_FILES.map((file) => `Edit(${anchored(file)})`),
  ...RUN_PROTECTED_DIRS.map((dir) => `Edit(${anchored(dir)}/**)`),
]

const PROTECTED_PATHS = [...RUN_PROTECTED_FILES, ...RUN_PROTECTED_DIRS].map((path) =>
  path.toLowerCase().split('/'),
)
const FLOATING_NAMES = new Set(PROTECTED_PATHS.filter((p) => p.length === 1).map((p) => p[0]!))
const INNER_NAMES = new Set(PROTECTED_PATHS.flatMap((p) => p.slice(1)))

function ruleParts(rule: string): { tool: string; spec?: string } | null {
  const open = rule.indexOf('(')
  if (open === -1) {
    return TOOL_NAME.test(rule) || MCP_SERVER_TOOLS.test(rule) ? { tool: rule } : null
  }
  const tool = rule.slice(0, open)
  if (!TOOL_NAME.test(tool) || !rule.endsWith(')')) return null
  let depth = 0
  for (let i = open; i < rule.length; i++) {
    const c = rule[i]!
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (depth <= 0 && /[\s,]/.test(c)) return null
  }
  return { tool, spec: rule.slice(open + 1, -1).trim() }
}

function writeRuleError(rule: string, spec: string | undefined): string | null {
  const example = '`Edit(tilbud/**)`'
  const anywhere = `\`${rule}\` lets a run write anywhere, its own instructions included. Name the folders it writes: ${example}.`
  if (spec === undefined || spec === '') return anywhere
  if (/[\\()]/.test(spec)) {
    return `\`${rule}\` is not a path Holi can read. Write it with \`/\` between folders and no parentheses: ${example}.`
  }
  const path = spec.replace(/^\.?\//, '')
  const segments = path
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
    .map((segment) => segment.toLowerCase())
  if (spec.startsWith('~') || path.startsWith('/') || segments.includes('..')) {
    return `\`${rule}\` names a place outside the vault. Name a folder in the vault: ${example}.`
  }
  const led = segments[0] !== undefined && !GLOB.test(segments[0])
  if (
    segments.some(
      (segment) =>
        segment.startsWith('.') ||
        FLOATING_NAMES.has(segment) ||
        (!led && INNER_NAMES.has(segment)),
    )
  ) {
    return `\`${rule}\` names a hidden folder or a file that tells later runs what to do (\`AGENTS.md\`, \`.claude/\`, \`.holi/\`). Name a folder of documents: ${example}.`
  }
  return segments.some((segment) => NAMED.test(segment)) ? null : anywhere
}

export function runRuleError(raw: string): string | null {
  const rule = raw.trim()
  const parts = rule === '' || /[\n\r]/.test(rule) ? null : ruleParts(rule)
  if (parts === null) {
    return '`allow` holds one permission rule per item, as `Tool` or `Tool(what)`: `Edit(tilbud/**)`'
  }
  const tool = parts.tool.toLowerCase()
  if (WRITE_TOOLS.has(tool)) return writeRuleError(rule, parts.spec)
  if (SHELL_TOOLS.has(tool) && (parts.spec === undefined || !/^[^*:]/.test(parts.spec))) {
    return `\`${rule}\` lets a run use any command, which can write anywhere. Name the command it runs: \`Bash(holi google read:*)\`.`
  }
  return null
}

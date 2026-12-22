import { AGENT_SURFACE_DIRS, AGENT_SURFACE_FILES } from './path-safety'

const WRITE_TOOLS = new Set(['edit', 'write', 'multiedit', 'notebookedit'])
const SHELL_TOOLS = new Set(['bash', 'powershell'])

const TOOL_NAME = /^[A-Za-z_][\w.-]*$/
const GLOB = /[*?[\]{}\\]/
const NAMED = /^[^*?[\]{}\\!]/

const SURFACE_ROOTS = [...AGENT_SURFACE_FILES, ...AGENT_SURFACE_DIRS]

export const RUN_DENY_RULES: readonly string[] = [
  ...AGENT_SURFACE_FILES.map((file) => `Edit(${file})`),
  ...AGENT_SURFACE_DIRS.map((dir) => `Edit(${dir}/**)`),
]

function ruleParts(rule: string): { tool: string; spec?: string } | null {
  const open = rule.indexOf('(')
  if (open === -1) return TOOL_NAME.test(rule) ? { tool: rule } : null
  const tool = rule.slice(0, open)
  if (!TOOL_NAME.test(tool) || !rule.endsWith(')')) return null
  let depth = 0
  for (let i = open; i < rule.length; i++) {
    if (rule[i] === '(') depth++
    else if (rule[i] === ')') depth--
    if (depth === 0 && i < rule.length - 1) return null
  }
  return depth === 0 ? { tool, spec: rule.slice(open + 1, -1).trim() } : null
}

const names = (segment: string): boolean =>
  NAMED.test(segment) && !(segment.startsWith('.') && GLOB.test(segment))

function reachesAgentSurface(segments: readonly string[]): boolean {
  const wild = segments.findIndex((segment) => GLOB.test(segment))
  const literal = (wild === -1 ? segments : segments.slice(0, wild)).map((s) => s.toLowerCase())
  if (literal.length === 0) return false
  return SURFACE_ROOTS.some((root) => {
    const parts = root.toLowerCase().split('/')
    const shared = Math.min(parts.length, literal.length)
    return parts.slice(0, shared).every((part, i) => part === literal[i])
  })
}

function writeRuleError(rule: string, spec: string | undefined): string | null {
  const anywhere = `\`${rule}\` lets a run write anywhere, its own instructions included. Name the folders it writes: \`Edit(tilbud/**)\`.`
  if (spec === undefined || spec === '') return anywhere
  const path = spec.replace(/^\.?\//, '')
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (spec.startsWith('~') || path.startsWith('/') || segments.includes('..')) {
    return `\`${rule}\` names a place outside the vault. Name a folder in the vault: \`Edit(tilbud/**)\`.`
  }
  if (!segments.some(names)) return anywhere
  if (reachesAgentSurface(segments)) {
    return `\`${rule}\` lets a run rewrite what every later run is told (\`AGENTS.md\`, \`.claude/\`, memory, Holis, automations). Name a folder of documents: \`Edit(tilbud/**)\`.`
  }
  return null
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

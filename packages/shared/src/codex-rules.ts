import { isAppFencedPath } from './app-bundle'
import { isHoliRunRule } from './holi'
import { isAgentSurfacePath, isHiddenPath, shownPathOrNull } from './path-safety'
import { RULE_WILDCARD, RUN_WRITE_TOOLS } from './run-rules'

function sandboxFolder(folder: string): string | null {
  if (isAgentSurfacePath(folder)) return null
  const rel = shownPathOrNull(folder)
  return rel === null || isAppFencedPath(rel) || isHiddenPath(rel) ? null : rel
}

const WRITE_TOOLS = new Set(RUN_WRITE_TOOLS)
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS'])

const RULE = /^([A-Za-z]+)(?:\((.*)\))?$/

export function vaultSandbox(
  allow: readonly string[],
): { ok: true; write: string[] } | { ok: false; rule: string; message: string } {
  const write: string[] = []
  for (const raw of allow) {
    const rule = raw.trim()
    const m = RULE.exec(rule)
    const tool = m?.[1] ?? ''
    const arg = m?.[2]?.trim()
    if (READ_TOOLS.has(tool)) continue
    if (isHoliRunRule(rule)) continue
    if (tool === 'Bash' && arg !== undefined && /^holi(\s|:|$)/.test(arg)) {
      return {
        ok: false,
        rule,
        message: `\`${rule}\` is a Holi command, which Codex's sandbox has no network to reach, so no run starts with it. Run it on Claude Code, or leave the rule out.`,
      }
    }
    if (!WRITE_TOOLS.has(tool)) {
      return {
        ok: false,
        rule,
        message: `\`${rule}\` is not a folder Codex's sandbox can allow, so no run starts with it. Its sandbox allows reads and writes to named folders only.`,
      }
    }
    const path = (arg ?? '').replace(/^\.\//, '')
    if (path.startsWith('~')) {
      return {
        ok: false,
        rule,
        message: `\`${rule}\` names a folder outside the vault, so no run starts with it. Name one in the vault, as \`Edit(tilbud/**)\`.`,
      }
    }
    const folder = path.endsWith('/**') ? path.slice(0, -3) : null
    const rel = folder === null || RULE_WILDCARD.test(folder) ? null : sandboxFolder(folder)
    if (rel === null) {
      return {
        ok: false,
        rule,
        message: `\`${rule}\` does not name a folder Codex's sandbox can make writable, so no run starts with it. Name one, as \`Edit(tilbud/**)\`.`,
      }
    }
    if (!write.includes(rel)) write.push(rel)
  }
  return { ok: true, write }
}

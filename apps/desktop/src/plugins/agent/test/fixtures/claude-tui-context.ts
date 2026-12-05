import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { claudeProvider } from '../../main/claude'
import { createClaudeCli } from '../../main/claude/cli'
import { resolveVaultAgentConfig } from '../../main/claude/config-dir'

/** A hook observation is evidence only when its native UUID and event agree. */
export type ClaudeIdentityObservation = {
  event: 'SessionStart' | 'UserPromptSubmit'
  sessionId: string
  cwd: string
  observedAt: number
}

export function observeClaudeIdentity(observation: ClaudeIdentityObservation, expectedRoot: string) {
  const sessionId = observation.sessionId
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId) ||
    resolve(observation.cwd) !== resolve(expectedRoot) ||
    !Number.isFinite(observation.observedAt) ||
    Date.now() - observation.observedAt > 30_000 ||
    observation.observedAt > Date.now()
  ) return null
  return { sessionId, event: observation.event, cwd: resolve(observation.cwd) }
}

/** Build the real provider-facing native surfaces without mutating vault trust. */
export function claudeNativeSurfaces(userData: string, resolveBin: () => string | null) {
  const provider = claudeProvider({
    userData,
    holiBin: () => process.execPath,
    systemPrefersDark: () => false,
    resolveBin,
  })
  return { provider, cli: createClaudeCli({ resolveBin }) }
}

export async function observedClaudeConfig(root: string) {
  const bytes = await readFile(`${resolve(root)}/.claude/settings.json`)
  return { path: '.claude/settings.json', sha256: createHash('sha256').update(bytes).digest('hex') }
}

export { resolveVaultAgentConfig }

import { cap, noParams, UnconfirmedOwnedProgramError } from '../../../main/plugin-api'
import { buildAgentEnv, resolveClaudeBin } from './claude/cli'
import type { AgentProbeOwner } from './probe-owner'
import { runProbe } from './run-probe'

const VERSION_TIMEOUT_MS = 5_000

interface VersionDeps {
  holi: string
  probes: AgentProbeOwner
  claudeBin?: () => string | null
  run?: (bin: string, args: string[], timeoutMs: number) => Promise<string>
}

interface Versions {
  holi: string
  claudeCode: string
}

export const versionCapabilities = (deps: VersionDeps) => {
  const claudeBin = deps.claudeBin ?? (() => resolveClaudeBin())
  const run =
    deps.run ??
    ((bin, args, timeoutMs) => runProbe(bin, args, { timeoutMs, env: buildAgentEnv(process.env) }))

  async function claudeCode(): Promise<string> {
    try {
      const bin = claudeBin()
      if (bin === null) return 'unknown'
      const out = await run(bin, ['--version'], VERSION_TIMEOUT_MS)
      const line = (out.trim().split('\n')[0] ?? '').replace(/\s*\(Claude Code\)$/, '')
      return line === '' ? 'unknown' : line
    } catch (error) {
      if (error instanceof UnconfirmedOwnedProgramError) throw error
      return 'unknown'
    }
  }

  return {
    'agent.version': cap({
      doors: ['cli'],
      cli: { args: [], summary: "Holi's version and the Claude Code version it runs" },
      params: noParams,
      run: async (): Promise<Versions> => ({
        holi: deps.holi,
        claudeCode: await deps.probes.run(claudeCode),
      }),
      text: (v) => `Holi ${v.holi}\nClaude Code ${v.claudeCode}`,
    }),
  }
}

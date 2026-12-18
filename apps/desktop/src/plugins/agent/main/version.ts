import { cap, execProgram, noParams, UnconfirmedOwnedProgramError } from '../../../main/plugin-api'
import { buildAgentEnv, resolveClaudeBin } from './claude/cli'
import type { AgentProbeOwner } from './probe-owner'

const VERSION_TIMEOUT_MS = 5_000

interface VersionDeps {
  holi: string
  probes: AgentProbeOwner
  claudeBin?: () => string | null
  run?: (bin: string, args: string[], timeoutMs: number) => Promise<string>
}

function defaultRun(bin: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execProgram(
      bin,
      args,
      {
        timeoutMs,
        maxBuffer: 64 * 1024,
        encoding: 'utf8',
        env: buildAgentEnv(process.env),
      },
      (err, stdout, _stderr, ownership) => {
        if (ownership?.kind === 'unconfirmed') {
          reject(
            err instanceof UnconfirmedOwnedProgramError &&
              err.cause === ownership.cause &&
              err.lease === ownership.lease
              ? err
              : new UnconfirmedOwnedProgramError(ownership.cause, ownership.lease, err),
          )
        } else if (err instanceof UnconfirmedOwnedProgramError) {
          reject(err)
        } else if (process.platform === 'win32' && ownership?.kind !== 'settled') {
          reject(
            new UnconfirmedOwnedProgramError(
              new Error('Windows version probe did not report ownership completion'),
              undefined,
              err,
            ),
          )
        } else if (err) reject(err)
        else resolve(stdout)
      },
    )
    child.stdin?.end()
  })
}

interface Versions {
  holi: string
  claudeCode: string
}

export const versionCapabilities = (deps: VersionDeps) => {
  const claudeBin = deps.claudeBin ?? (() => resolveClaudeBin())
  const run = deps.run ?? defaultRun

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

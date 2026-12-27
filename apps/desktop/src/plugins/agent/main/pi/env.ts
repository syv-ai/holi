import { buildAgentEnv } from '../claude/cli'

const PARENT_SESSION_ENV = [
  'PI_SESSION_ID',
  'PI_SESSION_FILE',
  'PI_PROVIDER',
  'PI_MODEL',
  'PI_REASONING_LEVEL',
  'PI_WORKTREE_SESSION_MANIFEST',
  'PI_WORKTREE_BRANCH_CONTINUATION',
  'PI_WORKTREE_CLEANUP_CONTINUATION',
] as const

export function buildPiEnv(
  base: NodeJS.ProcessEnv,
  opts: { binDir?: string | null; job?: string; reportToken?: string } = {},
): Record<string, string> {
  const { reportToken, ...agentOpts } = opts
  const env = buildAgentEnv(base, agentOpts)
  for (const key of PARENT_SESSION_ENV) delete env[key]
  delete env.HOLI_REPORT_TOKEN
  if (reportToken !== undefined) env.HOLI_REPORT_TOKEN = reportToken
  return env
}

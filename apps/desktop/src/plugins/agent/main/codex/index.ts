import { dirname, isAbsolute, join } from 'node:path'
import { isRunnable, resolveBin } from '../../../../main/plugin-api'
import { buildAgentEnv } from '../claude/cli'
import { hasCodexHistory } from '../native-history'
import { personCodexHome, prepareCodexHome, releaseCodexHome } from './home'
import { reconcileCodexSessionStart } from './hook-config'
import { CONVERSATION_ID, PTY_SESSION_ID } from '../host/pty-sessions'
import {
  hasJobs,
  type AgentProvider,
  type JobEvent,
  type JobRun,
  type JobsProvider,
  type RouteServer,
  type TurnRouteDeps,
} from '../provider'

/** @public */
export const SESSION_ENV = 'HOLI_AGENT_SESSION'
export const GENERATION_ENV = 'HOLI_AGENT_GENERATION'
export const VAULT_ROOT_ENV = 'HOLI_AGENT_VAULT_ROOT'
const GENERATION_ID = /^[0-9a-f]{32}$/

/** @public */
export function notInstalledText(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? 'Codex CLI not found on PATH. Install it with `npm install -g @openai/codex` (https://developers.openai.com/codex/cli) and restart Holi.'
    : 'Codex CLI not found on PATH. Install it (https://developers.openai.com/codex/cli) and restart Holi.'
}

const NOT_INSTALLED = notInstalledText()

export function resolveCodexBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env.HOLI_CODEX_BIN
  if (override && isRunnable(override)) return override
  return resolveBin('codex', env)
}

/** @public */
export const NOTIFY_SCRIPT = [
  `case "\${${SESSION_ENV}:-}" in p*) ;; *) exit 0 ;; esac`,
  `case "$${SESSION_ENV}" in *[!0-9a-fp]*) exit 0 ;; esac`,
  `holi_dir="\${${VAULT_ROOT_ENV}:-}"`,
  '[ -n "$holi_dir" ] && [ -f "$holi_dir/.holi/vault" ] || exit 0',
  'holi_env="$holi_dir/.holi/state/bridge.local.env"',
  'HOLI_BRIDGE_PORT=$(grep \'^HOLI_BRIDGE_PORT=\' "$holi_env" 2>/dev/null | head -n 1 | cut -d= -f2-)',
  'HOLI_BRIDGE_TOKEN=$(grep \'^HOLI_BRIDGE_TOKEN=\' "$holi_env" 2>/dev/null | head -n 1 | cut -d= -f2-)',
  'case "$HOLI_BRIDGE_PORT$HOLI_BRIDGE_TOKEN" in *[!0-9a-f]*) exit 0 ;; esac',
  `if [ -n "$HOLI_BRIDGE_PORT" ] && [ -n "$HOLI_BRIDGE_TOKEN" ]; then printf '%s' "$1" | curl -s -m 2 -o /dev/null -H 'content-type: application/json' --data-binary @- "http://127.0.0.1:$HOLI_BRIDGE_PORT/codex/turn-end?t=$HOLI_BRIDGE_TOKEN&session=$${SESSION_ENV}&generation=$${GENERATION_ENV}" >/dev/null 2>&1; fi`,
  'true',
].join('; ')

/** @public */
function notifyCommand(env: NodeJS.ProcessEnv, platform = process.platform): string[] | null {
  if (platform !== 'win32') return ['sh', '-c', NOTIFY_SCRIPT, 'holi-notify']
  const git = resolveBin('git', env, { platform })
  if (git === null || !isAbsolute(git)) return null
  const gitDir = dirname(git)
  const gitRoot = /[\\/]cmd$/i.test(gitDir) ? dirname(gitDir) : gitDir
  const shell = join(gitRoot, 'bin', 'sh.exe')
  if (!isAbsolute(shell) || !isRunnable(shell, { platform })) return null
  const utilities = join(gitRoot, 'usr', 'bin').replaceAll('\\', '/')
  const script = `PATH='${utilities.replaceAll("'", "'\\''")}:$PATH'; export PATH; ${NOTIFY_SCRIPT}`
  return [shell, '-c', script, 'holi-notify']
}

export const notifyOverride = (
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): string | null => {
  const command = notifyCommand(env, platform)
  return command === null ? null : `notify=${JSON.stringify(command)}`
}

/** @public */
export function readTurn(body: string): { name?: string; conversationId?: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return {}
  }
  if (parsed === null || typeof parsed !== 'object') return {}
  const r = parsed as Record<string, unknown>
  if (r.type !== 'agent-turn-complete') return {}
  const inputs = r['input-messages']
  const first = Array.isArray(inputs) && typeof inputs[0] === 'string' ? inputs[0] : undefined
  const thread = r['thread-id']
  if (typeof thread !== 'string' || !CONVERSATION_ID.test(thread)) return {}
  return {
    ...(typeof first === 'string' && first.trim() !== '' ? { name: first } : {}),
    conversationId: thread,
  }
}

const SESSION_START_SOURCES = new Set(['startup', 'resume', 'clear', 'compact', 'fork'])

function readSessionStart(body: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const event = parsed as Record<string, unknown>
  if (event.hook_event_name !== 'SessionStart') return null
  if (typeof event.session_id !== 'string' || !CONVERSATION_ID.test(event.session_id)) return null
  if (typeof event.source !== 'string' || !SESSION_START_SOURCES.has(event.source)) return null
  return event.session_id
}

/** @public */
export function registerCodexRoutes(server: RouteServer, deps: TurnRouteDeps): () => void {
  const removeSessionStart = server.route('/codex/session-start', {
    body: 'text',
    handle(remote, query, body) {
      const session = query.get('session') ?? ''
      const generation = query.get('generation') ?? ''
      const conversationId = readSessionStart(body)
      if (PTY_SESSION_ID.test(session) && GENERATION_ID.test(generation) && conversationId) {
        const additionalContext = deps.onSessionStart?.(remote, session, generation, conversationId)
        if (typeof additionalContext === 'string' && additionalContext.length > 0) {
          return {
            status: 200,
            body: JSON.stringify({
              hookSpecificOutput: {
                hookEventName: 'SessionStart',
                additionalContext,
              },
            }),
            contentType: 'application/json',
          }
        }
      }
      return { status: 204 }
    },
  })
  const removeTurnEnd = server.route('/codex/turn-end', {
    body: 'text',
    handle(remote, query, body) {
      const session = query.get('session') ?? ''
      const generation = query.get('generation') ?? ''
      const about = readTurn(body)
      if (PTY_SESSION_ID.test(session) && GENERATION_ID.test(generation) && about.conversationId) {
        deps.onTurnComplete?.(remote, session, generation, {
          conversationId: about.conversationId,
          ...(about.name === undefined ? {} : { name: about.name }),
        })
      }
      return { status: 204 }
    },
  })
  return () => {
    removeTurnEnd()
    removeSessionStart()
  }
}

/** @public */
export const NOTIFICATIONS_OVERRIDE = 'tui.notifications=["approval-requested"]'

function conversation(id: string): string {
  if (!CONVERSATION_ID.test(id)) throw new Error('Not a Codex conversation id.')
  return id
}

/** @public */
export function jobArgs({
  cwd,
  prompt,
  model,
  writable = [],
  readOnly = false,
  resume,
}: Omit<JobRun, 'state' | 'root'>): string[] {
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '-C',
    cwd,
    '--sandbox',
    readOnly ? 'read-only' : 'workspace-write',
    '-c',
    'approval_policy="never"',
    ...(readOnly ? [] : ['-c', 'sandbox_workspace_write.network_access=false']),
    ...(readOnly || writable.length === 0
      ? []
      : ['-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(writable)}`]),
    '-c',
    'web_search="disabled"',
    '-c',
    'tools.web_search=false',
    ...(model === undefined ? [] : ['-m', model]),
    ...(resume === undefined ? ['--'] : ['resume', '--', conversation(resume)]),
    prompt,
  ]
}

/** @public */
export function fenceArgs(dir: string): string[] {
  return [
    '-C',
    dir,
    '--sandbox',
    'workspace-write',
    '-c',
    'approval_policy="on-request"',
    '-c',
    'sandbox_workspace_write.network_access=false',
    '-c',
    'web_search="disabled"',
    '-c',
    'tools.web_search=false',
  ]
}

function messageOf(r: Record<string, unknown>): string {
  const error = r['error']
  const nested =
    error !== null && typeof error === 'object'
      ? (error as Record<string, unknown>)['message']
      : undefined
  const own = r['message']
  const text = typeof nested === 'string' ? nested : typeof own === 'string' ? own : ''
  return text.trim() === '' ? 'Codex reported an error.' : text.trim()
}

function tokensOf(r: Record<string, unknown>): number | null {
  const usage = r['usage']
  if (usage === null || typeof usage !== 'object') return null
  const u = usage as Record<string, unknown>
  const count = (key: string): number => {
    const n = u[key]
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0
  }
  const total = count('input_tokens') + count('output_tokens')
  return total > 0 ? total : null
}

/** @public */
export function readJobEvent(line: string): JobEvent | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') return null
  const r = parsed as Record<string, unknown>
  switch (r['type']) {
    case 'thread.started': {
      const id = r['thread_id']
      return typeof id === 'string' && CONVERSATION_ID.test(id) ? { kind: 'thread', id } : null
    }
    case 'item.completed': {
      const item = r['item']
      if (item === null || typeof item !== 'object') return null
      const value = item as Record<string, unknown>
      return value.type === 'agent_message' &&
        (value.phase === undefined || value.phase === 'final_answer') &&
        typeof value.text === 'string'
        ? { kind: 'assistant-output', text: value.text }
        : null
    }
    case 'turn.started':
      return { kind: 'turn-started' }
    case 'turn.completed': {
      const tokens = tokensOf(r)
      return tokens === null ? { kind: 'turn-completed' } : { kind: 'turn-completed', tokens }
    }
    case 'turn.failed':
      return { kind: 'turn-failed', message: messageOf(r) }
    case 'error':
      return { kind: 'error', message: messageOf(r) }
    default:
      return null
  }
}

export interface CodexProviderDeps {
  resolveBin?: () => string | null
  base?: NodeJS.ProcessEnv
  env?: () => Record<string, string>
}

export function codexProvider(deps: CodexProviderDeps = {}): JobsProvider {
  const base = deps.base ?? process.env
  const person = (): NodeJS.ProcessEnv => ({ ...base, ...deps.env?.() })
  const bin = deps.resolveBin ?? (() => resolveCodexBin(base))
  const provider: AgentProvider = {
    id: 'codex',
    label: 'Codex',
    notInstalled: NOT_INSTALLED,
    installed: () => bin() !== null,
    configure: async ({ root }) => {
      await reconcileCodexSessionStart(root)
      return { dir: personCodexHome(person()) }
    },
    async canResume(command, cwd, id) {
      const home = command.env.CODEX_HOME ?? personCodexHome(person())
      return hasCodexHistory(home, cwd, id)
    },
    terminal(target, opts = {}) {
      const path = bin()
      if (path === null) return null
      const env = buildAgentEnv(base, { binDir: target.binDir })
      const notify = notifyOverride(env)
      delete env[SESSION_ENV]
      delete env[GENERATION_ENV]
      delete env[VAULT_ROOT_ENV]
      if (opts.session !== undefined) env[SESSION_ENV] = opts.session
      if (opts.generation !== undefined) env[GENERATION_ENV] = opts.generation
      env[VAULT_ROOT_ENV] = target.root
      if (opts.fence !== undefined) {
        const { dir, state } = opts.fence
        env.CODEX_HOME = prepareCodexHome(state, [dir, dirname(dir), target.root], person())
      }
      const asked = opts.prompt === undefined || opts.prompt.trim() === '' ? undefined : opts.prompt
      return {
        bin: path,
        args: [
          ...(notify === null ? [] : ['-c', notify]),
          '-c',
          NOTIFICATIONS_OVERRIDE,
          ...(opts.fence === undefined ? [] : fenceArgs(opts.fence.dir)),
          ...(opts.resume === undefined
            ? asked === undefined
              ? []
              : ['--', asked]
            : opts.resume === 'pick'
              ? ['resume']
              : [
                  'resume',
                  '--',
                  conversation(opts.resume),
                  ...(asked === undefined ? [] : [asked]),
                ]),
        ],
        env,
      }
    },
    release: (state, signal) => releaseCodexHome(state, person(), signal),
    capabilities: {
      documentContext: true,
      asksFirst: true,
      turns: { routes: registerCodexRoutes },
      fenced: 'sandbox',
      vaultRun: { holiCommands: false, beyondRules: 'refused', reports: 'last-message' },
      jobs: {
        command(run) {
          const path = bin()
          if (path === null) return null
          const preset = deps.env?.() ?? {}
          const env = buildAgentEnv({ ...base, ...preset })
          delete env[SESSION_ENV]
          delete env[GENERATION_ENV]
          delete env[VAULT_ROOT_ENV]
          env.CODEX_HOME = prepareCodexHome(
            run.state,
            [run.cwd, dirname(run.cwd), run.root],
            person(),
          )
          return { bin: path, args: jobArgs(run), env }
        },
        event: readJobEvent,
      },
    },
  }
  if (!hasJobs(provider)) throw new Error('Codex jobs capability is unavailable')
  return provider
}

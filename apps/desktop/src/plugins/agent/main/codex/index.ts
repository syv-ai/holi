import { statSync } from 'node:fs'
import { dirname } from 'node:path'
import { isRunnable, resolveBin, resolveBundledWindowsNode } from '../../../../main/plugin-api'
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
export const notifyOverride = (): string =>
  `notify=${JSON.stringify(['sh', '-c', NOTIFY_SCRIPT, 'holi-notify'])}`

/** @public */
export const NOTIFY_JS = [
  'try{',
  'const e=process.env,s=e.HOLI_AGENT_SESSION||"",r=e.HOLI_AGENT_VAULT_ROOT||"",fs=require("fs");',
  'if(/^p[0-9a-fp]*$/.test(s)&&r&&fs.statSync(r+"/.holi/vault").isFile()){',
  'const t=fs.readFileSync(r+"/.holi/state/bridge.local.env","utf8").split("\\n");',
  'const g=n=>{const l=t.find(x=>x.startsWith(n+"="));return l?l.slice(n.length+1):""};',
  'const p=g("HOLI_BRIDGE_PORT"),k=g("HOLI_BRIDGE_TOKEN");',
  'if(p&&k&&/^[0-9a-f]*$/.test(p+k)){',
  'setTimeout(()=>process.exit(0),2e3).unref();',
  'const q=require("http").request("http://127.0.0.1:"+p+"/codex/turn-end?t="+k+"&session="+s+"&generation="+encodeURIComponent(e.HOLI_AGENT_GENERATION||""),',
  '{method:"POST",agent:false,headers:{"content-type":"application/json"}},x=>x.resume());',
  'q.on("error",()=>{});q.end(process.argv[1]||"")',
  '}}',
  '}catch(_){}',
].join('')

/** @public */
export const windowsNotifyOverride = (node: string): string =>
  `notify=${JSON.stringify([node, '-e', NOTIFY_JS])}`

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
  platform?: NodeJS.Platform
  windowsNode?: () => string | null
}

function bundledNode(): string | null {
  const node = resolveBundledWindowsNode()
  try {
    return node !== null && statSync(node).isFile() ? node : null
  } catch {
    return null
  }
}

export function codexProvider(deps: CodexProviderDeps = {}): JobsProvider {
  const base = deps.base ?? process.env
  const person = (): NodeJS.ProcessEnv => ({ ...base, ...deps.env?.() })
  const bin = deps.resolveBin ?? (() => resolveCodexBin(base))
  const platform = deps.platform ?? process.platform
  const windowsNode = deps.windowsNode ?? bundledNode
  let warnedNoNode = false
  const notifyArgs = (): string[] => {
    if (platform !== 'win32') return ['-c', notifyOverride()]
    const node = windowsNode()
    if (node !== null) return ['-c', windowsNotifyOverride(node)]
    if (!warnedNoNode) {
      warnedNoNode = true
      console.error(
        "[codex] Holi's bundled Node was not found, so Codex starts without its turn-end hook.",
      )
    }
    return []
  }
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
          ...notifyArgs(),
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
      turns: { routes: registerCodexRoutes },
      fenced: 'sandbox',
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

import type { RouteServer, TurnRouteDeps } from '../provider'
import { JOB_ID } from './listing'
import type { SessionChannel } from './messaging'

const EMPTY = { status: 204 } as const

const PIPE = /^\\\\\.\\pipe\\[^\x00-\x1f\\]+(?:\\[^\x00-\x1f\\]+)*$/

function channelOf(body: string, platform: NodeJS.Platform): SessionChannel | null {
  if (body.trim() === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') return null
  const { socket, token } = parsed as Record<string, unknown>
  if (typeof socket !== 'string' || typeof token !== 'string') return null
  const isPlace = socket.startsWith('/') || (platform === 'win32' && PIPE.test(socket))
  if (!isPlace || socket.length > 1024 || /[\0\n]/.test(socket)) return null
  if (!/^[\w.-]{1,512}$/.test(token)) return null
  return { socket, token }
}

export function registerAgentRoutes(
  server: RouteServer,
  deps: TurnRouteDeps,
  platform: NodeJS.Platform = process.platform,
): () => void {
  const log = deps.log ?? ((msg: string) => console.log(`[agent] ${msg}`))

  const channel = (remote: string, job: string, body: string): void => {
    const found = channelOf(body, platform)
    if (found !== null) deps.onChannel?.(remote, job, found)
  }

  const turn = (active: boolean) =>
    server.route(active ? '/turn/start' : '/turn/end', {
      body: active ? 'text' : 'discard',
      async handle(remote, query, body) {
        const job = query.get('job') ?? ''
        const raw = query.get('pending')
        const pending = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null
        const rawPid = query.get('pid')
        const pid = rawPid !== null && /^[1-9]\d{0,9}$/.test(rawPid) ? Number(rawPid) : undefined
        if (!JOB_ID.test(job)) return EMPTY
        if (active) channel(remote, job, body)
        const tree = await deps.onTurn(
          remote,
          job,
          active,
          active ? null : pending,
          active ? pid : undefined,
        )
        if (typeof tree !== 'string' || !/^[0-9a-f]{7,64}$/.test(tree)) return EMPTY
        return { status: 200, body: JSON.stringify({ tree }), contentType: 'application/json' }
      },
    })

  const undo = [
    turn(true),
    turn(false),
    server.route('/turn/ask', {
      body: 'discard',
      handle(remote, query) {
        const job = query.get('job') ?? ''
        if (JOB_ID.test(job)) deps.onAsked?.(remote, job)
        return EMPTY
      },
    }),
    server.route('/session', {
      body: 'text',
      handle(remote, query, body) {
        const job = query.get('job') ?? ''
        if (JOB_ID.test(job)) channel(remote, job, body)
        return EMPTY
      },
    }),
    server.route('/statusline', {
      body: 'text',
      handle(remote, query, body) {
        const job = query.get('job') ?? ''
        if (JOB_ID.test(job)) {
          try {
            deps.onStatus?.(remote, job, JSON.parse(body))
          } catch (error) {
            log(`statusline failed: ${String(error)}`)
          }
        }
        return EMPTY
      },
    }),
  ]
  return () => undo.forEach((u) => u())
}

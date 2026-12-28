import type { SessionSummary } from '../claude/listing'
import { PTY_SESSION_ID } from './pty-sessions'
import type { StartResult } from './sessions'

interface StartedFor {
  work: string
  session: string
}

export type StartedForByVault = Record<string, StartedFor>

export function parseStartedFor(raw: unknown): StartedForByVault {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(
    Object.entries(raw as Record<string, Partial<StartedFor> | null>).filter(
      ([, one]) => typeof one?.work === 'string' && typeof one.session === 'string',
    ),
  ) as StartedForByVault
}

export type OneSessionResult = StartResult | { ok: true; sessionId: string; terminalId: null }

export interface OneSessionDeps {
  read(): Promise<StartedFor | null>
  write(started: StartedFor): Promise<void>
  sessions(): Promise<readonly SessionSummary[]>
  gone(id: string): Promise<boolean>
}

export function createOneSession(deps: OneSessionDeps) {
  let remembered: StartedFor | null = null
  let last: Promise<unknown> = Promise.resolve()

  async function startOrFind(
    work: string,
    start: () => Promise<StartResult>,
  ): Promise<OneSessionResult> {
    remembered ??= await deps.read()
    const rows = await deps.sessions()
    if (remembered?.work === work) {
      const { session } = remembered
      if (rows.some((row) => row.id === session))
        return { ok: true, sessionId: session, terminalId: null }
      if (!PTY_SESSION_ID.test(session) && !(await deps.gone(session)))
        return {
          ok: false,
          message:
            'An agent was already asked, and Holi cannot see if it is still running. Try again in a moment.',
        }
    }
    const other =
      rows.find((row) => row.state === 'needs-you') ?? rows.find((row) => row.state !== 'idle')
    if (other !== undefined)
      return {
        ok: false,
        message:
          other.state === 'needs-you'
            ? `“${other.name}” is waiting for your answer in this vault. Answer or stop it, then ask again.`
            : `“${other.name}” is working in this vault. Ask again when it is done.`,
      }
    const started = await start()
    const session = 'sessionId' in started ? started.sessionId : undefined
    if (session !== undefined) {
      remembered = { work, session }
      await deps
        .write(remembered)
        .catch((error: unknown) => console.error('[agent] the session was not kept:', error))
    }
    return started
  }

  return {
    start(work: string, start: () => Promise<StartResult>): Promise<OneSessionResult> {
      const next = last.then(() => startOrFind(work, start))
      last = next.catch(() => undefined)
      return next
    },
  }
}

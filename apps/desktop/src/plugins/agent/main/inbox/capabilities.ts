import {
  cap,
  CapabilityError,
  noParams,
  optionalStringParam,
  paramsObject,
  requireOpen,
  shownPath,
  stringParam,
} from '../../../../main/plugin-api'
import type { Inbox, RaiseResult } from './inbox'
import type { InboxView } from './rules'
import { appendWorkLog, workLogPath } from './work-log'

export interface InboxCapabilitiesDeps {
  inbox: Inbox
  liveRemote(): string | null
  now?: () => Date
  trackMutation?<T>(work: () => Promise<T>): Promise<T>
}

const MAX_TITLE = 120
const MAX_LINE = 400
const NOTIFY_SESSION_ID = /^(?:[0-9a-f]{8}|[pjr][0-9a-f]{12})$/

function bounded(raw: Record<string, unknown>, key: string, max: number): string {
  const value = stringParam(raw, key).trim()
  if (value === '') throw new CapabilityError('BAD_REQUEST', `${key} is empty`)
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

const NOTIFY_TEXT: Record<RaiseResult, string> = {
  banner: 'notified',
  inbox: 'added to the inbox',
  repeat: 'already in the inbox, not repeated',
  disabled: 'Inbox is disabled in Settings.',
}

export const inboxCapabilities = (deps: InboxCapabilitiesDeps) => {
  const now = deps.now ?? (() => new Date())
  const trackMutation = <T>(work: () => Promise<T>): Promise<T> =>
    deps.trackMutation?.(work) ?? work()
  const logQuietly = async (root: string, text: string): Promise<void> => {
    await appendWorkLog(root, now(), text).catch((err: unknown) =>
      console.error(`[agent] ${workLogPath(now())}:`, err),
    )
  }

  return {
    'agent.notify': cap({
      doors: ['cli'],
      cli: {
        args: ['title', 'line'],
        summary:
          'tell the person something that needs them; --path <file> or --session <id> is what it opens',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const path = optionalStringParam(p, 'path')
        const session = optionalStringParam(p, 'session')
        if (session !== undefined && !NOTIFY_SESSION_ID.test(session)) {
          throw new CapabilityError('BAD_REQUEST', `not a session id: ${session}`)
        }
        const rel = path === undefined ? undefined : shownPath(path)
        return {
          title: bounded(p, 'title', MAX_TITLE),
          line: bounded(p, 'line', MAX_LINE),
          ...(rel === undefined ? {} : { path: rel }),
          ...(session === undefined ? {} : { session }),
        }
      },
      run: async (ctx, notice): Promise<RaiseResult> => {
        requireOpen(ctx)
        const result = await trackMutation(async () => {
          const link = notice.path === undefined ? '' : ` [[${notice.path}]]`
          const line = `${notice.title}: ${notice.line}${link}`
          const raised = await deps.inbox.raise(notice)
          if (raised !== 'disabled' && raised !== 'repeat') await logQuietly(ctx.root, line)
          return raised
        })
        if (result === 'disabled') throw new CapabilityError('FORBIDDEN', NOTIFY_TEXT.disabled)
        return result
      },
      text: (result) => NOTIFY_TEXT[result],
    }),

    'agent.log': cap({
      doors: ['cli', 'ui'],
      cli: {
        args: ['line'],
        summary: "add a line to today's work log, .holi/state/log/<date>.local.md",
      },
      params: (raw) => ({ line: bounded(paramsObject(raw), 'line', MAX_LINE) }),
      run: async (ctx, { line }): Promise<string> => {
        return trackMutation(async () => {
          const at = now()
          if (!(await appendWorkLog(ctx.root, at, line)))
            throw new CapabilityError(
              'FORBIDDEN',
              `${workLogPath(at)} is a link, or is in a linked folder, so nothing was logged.`,
            )
          return workLogPath(at)
        })
      },
      text: (path) => `logged to ${path}`,
    }),

    'agent.inbox': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx): Promise<InboxView> => {
        if (deps.liveRemote() !== ctx.remote) return { entries: [], unread: 0 }
        return deps.inbox.view()
      },
    }),

    'agent.inboxDismiss': cap({
      doors: ['ui'],
      params: (raw) => ({ id: stringParam(paramsObject(raw), 'id') }),
      run: async (ctx, { id }): Promise<InboxView> => {
        requireOpen(ctx)
        return trackMutation(() => deps.inbox.dismiss(id))
      },
    }),

    'agent.inboxSeen': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx): Promise<InboxView> => {
        requireOpen(ctx)
        return trackMutation(() => deps.inbox.seen())
      },
    }),
  }
}

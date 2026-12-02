/**
 * The agent inbox's capabilities (docs/features/agent-inbox.md), under the
 * agent's own namespace: `holi agent notify` and `holi agent log` for the
 * agent, and the inbox's list, dismiss and seen for the renderer.
 *
 * `notify` is the agent telling the person something worth their attention;
 * `log` is a line in the work log and nothing else, for what is worth
 * remembering but not an interruption. Both are harmless (a banner and a line
 * on this machine), so the seed allows them without a prompt; the quiet is in
 * the inbox's rules, not a gate.
 *
 * Both need Holi to have the vault open: the `holi` command finds Holi through
 * the vault's bridge file, which Holi deletes when it leaves the vault. A
 * session that outlives a switch away from its vault reaches nothing.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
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
  /** The open vault's remote, or null with none open. */
  liveRemote(): string | null
  now?: () => Date
  /** Admit the complete durable operation into activation teardown. */
  trackMutation?<T>(work: () => Promise<T>): Promise<T>
}

/** Long enough for a sentence, short enough for a banner. */
const MAX_TITLE = 120
const MAX_LINE = 400
const NOTIFY_SESSION_ID = /^(?:[0-9a-f]{8}|[pj][0-9a-f]{12})$/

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
  /** Best-effort where a notice is the point: the person has been told. */
  const logQuietly = (root: string, text: string): Promise<void> =>
    appendWorkLog(root, now(), text).catch((err: unknown) =>
      console.error(`[agent] ${workLogPath(now())}:`, err),
    )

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
        // What the entry opens is shown to the person, so it is held to what
        // `holi docs open` may show: never machine state or a secret file.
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
      doors: ['cli'],
      cli: {
        args: ['line'],
        summary: "add a line to today's work log, .holi/state/log/<date>.local.md",
      },
      params: (raw) => ({ line: bounded(paramsObject(raw), 'line', MAX_LINE) }),
      run: async (ctx, { line }): Promise<string> => {
        return trackMutation(async () => {
          const at = now()
          await appendWorkLog(ctx.root, at, line)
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

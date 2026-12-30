import { validRequest } from './capabilities'
import {
  fenceUntrusted,
  providerRecovery,
  isProviderWrite,
  type ProviderOperationError,
  type UntrustedSource,
} from '@holi/shared'
import {
  cap,
  CapabilityError,
  paramsObject,
  type CapabilityContext,
  type PluginCtx,
} from '../../../main/plugin-api'
import type { ProviderOperation, ProviderRequest, ProviderServiceKind } from '@holi/shared'

export type AskBeforeSend = (
  ctx: Pick<CapabilityContext, 'caller'>,
  outgoing: 'mail.send',
) => Promise<void>

type Kind = ProviderServiceKind
type CliOperation = {
  kind: Kind
  operation: string
  verb?: string
  cli: {
    args: readonly string[]
    values: readonly string[]
    many?: readonly string[]
    flags?: readonly string[]
    summary: string
    stdin?: string
    stdinOnDash?: true
    stdinUnless?: string
  }
  request(params: Record<string, unknown>): Record<string, unknown>
  outgoing?: true
  review?: true
}

const source: Record<Kind, UntrustedSource> = {
  mail: 'mail',
  calendar: 'calendar',
  contacts: 'contacts',
}

const selector = ['provider', 'account']
const operations: readonly CliOperation[] = [
  {
    kind: 'mail',
    operation: 'accounts',
    cli: { args: [], values: [], summary: 'list connected mail accounts' },
    request: () => ({}),
  },
  {
    kind: 'calendar',
    operation: 'accounts',
    cli: { args: [], values: [], summary: 'list connected calendar accounts' },
    request: () => ({}),
  },
  {
    kind: 'contacts',
    operation: 'accounts',
    cli: { args: [], values: [], summary: 'list connected contact accounts' },
    request: () => ({}),
  },
  {
    kind: 'mail',
    operation: 'folders',
    cli: {
      args: [],
      values: selector,
      summary: 'list mail folders; use holi mail accounts to discover accounts',
    },
    request: () => ({}),
  },
  {
    kind: 'mail',
    operation: 'labels',
    cli: { args: [], values: selector, summary: 'list mail labels' },
    request: () => ({}),
  },
  {
    kind: 'mail',
    operation: 'threads',
    verb: 'search',
    cli: {
      args: [],
      values: [...selector, 'folder', 'query', 'cursor', 'limit'],
      summary: 'search or list mail threads',
    },
    request: (p) => ({
      ...(p.folder === undefined ? {} : { folderId: p.folder }),
      ...(p.query === undefined ? {} : { query: p.query }),
      ...(p.cursor === undefined ? {} : { cursor: p.cursor }),
      ...(p.limit === undefined ? {} : { limit: Number(p.limit) }),
    }),
  },
  {
    kind: 'mail',
    operation: 'messages',
    verb: 'read',
    cli: { args: ['thread'], values: selector, summary: 'read a mail thread' },
    request: (p) => ({ threadId: p.thread }),
  },
  {
    kind: 'mail',
    operation: 'createDraft',
    verb: 'draft',
    cli: {
      args: [],
      values: [...selector, 'subject'],
      many: ['to', 'cc', 'bcc'],
      summary: 'create a mail draft; provide the plain-text body on stdin',
      stdin: 'body',
    },
    request: (p) => ({ draft: draftFrom(p) }),
  },
  {
    kind: 'mail',
    operation: 'updateDraft',
    verb: 'draft-update',
    cli: {
      args: ['draft'],
      values: [...selector, 'subject'],
      many: ['to', 'cc', 'bcc'],
      summary: 'replace a mail draft’s recipients and plain-text content from stdin',
      stdin: 'body',
    },
    request: (p) => {
      const { to, cc, bcc, subject, bodyText } = draftFrom(p)
      return { draftId: required(p, 'draft'), draft: { to, cc, bcc, subject, bodyText } }
    },
  },
  {
    kind: 'mail',
    operation: 'reviewDraft',
    verb: 'review',
    cli: {
      args: [],
      values: [...selector, 'draft'],
      summary: 'review an existing draft before sending',
    },
    request: (p) => ({ draftId: required(p, 'draft') }),
    review: true,
  },
  {
    kind: 'mail',
    operation: 'send',
    cli: {
      args: [],
      values: [...selector, 'subject', 'draft', 'review'],
      many: ['to', 'cc'],
      summary:
        'send a mail using --to, --cc, --subject and plain-text body on stdin; use --provider and --account, or --draft <id> --review <value> from holi mail review',
      stdin: 'body',
      stdinUnless: 'draft',
    },
    request: (p) => {
      if (p.draft === undefined) {
        if (p.review !== undefined)
          throw new CapabilityError('BAD_REQUEST', '--review requires --draft')
        if (p.bcc !== undefined)
          throw new CapabilityError('BAD_REQUEST', '--bcc is only available when creating a draft')
        return { draft: draftFrom(p) }
      }
      if (['body', 'subject', 'to', 'cc', 'bcc'].some((key) => p[key] !== undefined))
        throw new CapabilityError(
          'BAD_REQUEST',
          '--draft cannot be combined with message content or recipients',
        )
      if (typeof p.review !== 'string' || p.review.length === 0)
        throw new CapabilityError(
          'BAD_REQUEST',
          'Sending an existing draft requires --review from holi mail review',
        )
      return { draftId: required(p, 'draft') }
    },
    outgoing: true,
  },
  {
    kind: 'mail',
    operation: 'triage',
    cli: {
      args: ['thread', 'action'],
      values: selector,
      summary: 'change a thread: archive, restore, trash, untrash, read, unread, star or unstar',
    },
    request: (p) => ({ threadId: p.thread, action: p.action }),
  },
  {
    kind: 'calendar',
    operation: 'calendars',
    cli: {
      args: [],
      values: selector,
      summary: 'list calendars; use holi calendar accounts to discover accounts',
    },
    request: () => ({}),
  },
  {
    kind: 'calendar',
    operation: 'events',
    verb: 'agenda',
    cli: {
      args: ['calendar'],
      values: [...selector, 'from', 'to', 'cursor', 'limit'],
      summary: 'list calendar events in an ISO date range',
    },
    request: (p) => ({
      calendarId: p.calendar,
      from: p.from,
      to: p.to,
      ...(p.cursor === undefined ? {} : { cursor: p.cursor }),
      ...(p.limit === undefined ? {} : { limit: Number(p.limit) }),
    }),
  },
  {
    kind: 'contacts',
    operation: 'addressBooks',
    verb: 'address-books',
    cli: {
      args: [],
      values: selector,
      summary: 'list contact address books; use holi contacts accounts to discover accounts',
    },
    request: () => ({}),
  },
  {
    kind: 'contacts',
    operation: 'contacts',
    verb: 'list',
    cli: {
      args: ['address-book'],
      values: [...selector, 'cursor', 'limit'],
      summary: 'list contacts in a discoverable address book',
    },
    request: (p) => ({
      addressBookId: p['address-book'],
      ...(p.cursor === undefined ? {} : { cursor: p.cursor }),
      ...(p.limit === undefined ? {} : { limit: Number(p.limit) }),
    }),
  },
]

function draftFrom(p: Record<string, unknown>) {
  const subject = required(p, 'subject')
  const bodyText = required(p, 'body')
  const addresses = (name: string) =>
    values(p[name])
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .map((address) => {
        if (!address.trim() || address.startsWith('--') || /[\r\n]/.test(address))
          throw new CapabilityError('BAD_REQUEST', 'Invalid recipient')
        return { address }
      })
  const to = addresses('to')
  const cc = addresses('cc')
  const bcc = addresses('bcc')
  if (to.length === 0) throw new CapabilityError('BAD_REQUEST', '--to is required')
  return { to, cc, bcc, subject, bodyText, attachments: [] }
}

function values(value: unknown): string[] {
  return value === undefined
    ? []
    : Array.isArray(value)
      ? value.filter((v): v is string => typeof v === 'string')
      : typeof value === 'string'
        ? [value]
        : []
}

function required(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  if (typeof value !== 'string' || value.length === 0)
    throw new CapabilityError('BAD_REQUEST', `--${key} is required`)
  return value
}

const textFields = new Set([
  'name',
  'title',
  'subject',
  'body',
  'sender',
  'replyTo',
  'to',
  'cc',
  'bcc',
  'attachments',
  'bodyText',
  'filename',
  'phoneNumbers',
  'address',
  'recurrence',
  'mediaType',
  'contentId',
])

function fence(value: unknown, kind: Kind, field = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => fence(item, kind, field))
  if (typeof value === 'string' && textFields.has(field)) return fenceUntrusted(value, source[kind])
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, fence(child, kind, key)]),
  )
}

function providerSelector(params: Record<string, unknown>) {
  const provider = params.provider
  const account = params.account
  if (provider !== undefined && (typeof provider !== 'string' || provider.length === 0))
    throw new CapabilityError('BAD_REQUEST', '--provider must be a non-empty value')
  if (account !== undefined && (typeof account !== 'string' || account.length === 0))
    throw new CapabilityError('BAD_REQUEST', '--account must be a non-empty value')
  return { provider, account }
}

function providerFailure(error: ProviderOperationError, operation: string): CapabilityError {
  const recovery = providerRecovery(error, operation)
  const code: CapabilityError['code'] =
    recovery.action === 'reconnect'
      ? 'UNAUTHORIZED'
      : recovery.action === 'wait'
        ? 'RATE_LIMITED'
        : error.code === 'not-found'
          ? 'NOT_FOUND'
          : error.code === 'conflict'
            ? 'CONFLICT'
            : error.code === 'invalid-input'
              ? 'BAD_REQUEST'
              : 'UNAVAILABLE'
  const next =
    recovery.action === 'wait' && error.retryAfterMs !== undefined
      ? 'Wait at least ' + Math.ceil(error.retryAfterMs / 1000) + ' seconds before retrying.'
      : recovery.next
  return new CapabilityError(code, recovery.message, next)
}

function listFor(host: PluginCtx, kind: Kind) {
  return kind === 'mail'
    ? host.mailProviders(true)
    : kind === 'calendar'
      ? host.calendarProviders(true)
      : host.contactProviders(true)
}

export function providerCliCapabilities(host: PluginCtx, askBeforeSend: AskBeforeSend) {
  return Object.fromEntries(
    operations.map((entry) => {
      const name = `${entry.kind}.${entry.verb ?? entry.operation}`
      return [
        name,
        cap({
          doors: ['cli'] as const,
          cli: entry.cli,
          params: (raw) => paramsObject(raw),
          run: async (ctx, params) => {
            if (entry.operation === 'accounts')
              return (await listFor(host, entry.kind)).map(({ provider, account }) => ({
                provider,
                account,
              }))
            const selector = providerSelector(params)
            const services = await listFor(host, entry.kind)
            const saved = (await host.communicationsSelections?.())?.[entry.kind]
            const matches = services.filter(
              (service) =>
                (selector.provider === undefined || service.provider === selector.provider) &&
                (selector.account === undefined || service.account === selector.account) &&
                (selector.provider !== undefined ||
                  selector.account !== undefined ||
                  saved === undefined ||
                  (saved &&
                    service.provider === saved.provider &&
                    service.account === saved.account &&
                    service.bindingId === saved.bindingId)),
            )
            if (matches.length === 0) {
              if (selector.provider && selector.account) {
                const availability = await host.providerAvailability(
                  entry.kind,
                  selector.provider,
                  selector.account,
                )
                if (availability) throw providerFailure(availability, entry.operation)
              }
              if (
                saved &&
                (selector.provider === undefined || selector.provider === saved.provider) &&
                (selector.account === undefined || selector.account === saved.account)
              ) {
                const availability = await host.providerAvailability(
                  entry.kind,
                  saved.provider,
                  saved.account,
                  saved.bindingId,
                )
                if (availability) throw providerFailure(availability, entry.operation)
              }
              throw new CapabilityError(
                'UNAVAILABLE',
                `No connected ${entry.kind} provider matches this selection; connect or select an account explicitly`,
              )
            }
            if (matches.length !== 1)
              throw new CapabilityError(
                'BAD_REQUEST',
                `More than one ${entry.kind} account matches; pass --provider and --account`,
              )
            const service = matches[0]!
            const operation = entry.operation
            const availability = await host.providerAvailability(
              entry.kind,
              service.provider,
              service.account,
              service.bindingId,
            )
            if (availability) throw providerFailure(availability, operation)
            if (!service.operations.includes(operation as ProviderOperation<Kind>))
              throw new CapabilityError(
                'UNAVAILABLE',
                `${operation} is unavailable for the selected ${entry.kind} account`,
              )
            if (
              entry.operation === 'send' &&
              params.draft === undefined &&
              (!selector.provider || !selector.account)
            )
              throw new CapabilityError(
                'BAD_REQUEST',
                'Inline sends require --provider and --account',
              )
            const request = entry.request(params)
            if (!validRequest(entry.kind, operation, request))
              throw new CapabilityError('BAD_REQUEST', 'Invalid arguments for ' + name)
            if (entry.review) {
              const reviewed = await execute(
                host,
                entry.kind,
                service.provider,
                service.account,
                operation,
                request,
                service.bindingId,
              )
              if (!reviewed.ok) throw providerFailure(reviewed.error, operation)
              const value = reviewed.value as {
                fingerprint: string
                sender: string
                to: string[]
                cc: string[]
                bcc: string[]
                subject: string
                body: string
                attachments: string[]
              }
              return fence(
                {
                  ...value,
                  review: Buffer.from(
                    JSON.stringify({
                      remote: ctx.remote,
                      provider: service.provider,
                      account: service.account,
                      bindingId: service.bindingId ?? '',
                      draftId: request.draftId,
                      fingerprint: value.fingerprint,
                    }),
                  ).toString('base64url'),
                },
                entry.kind,
              )
            }
            if (entry.outgoing) {
              if (typeof params.review === 'string') {
                let binding: unknown
                try {
                  binding = JSON.parse(Buffer.from(params.review, 'base64url').toString())
                } catch {
                  binding = null
                }
                const review = binding as Record<string, unknown> | null
                if (
                  !review ||
                  typeof review.fingerprint !== 'string' ||
                  !review.fingerprint ||
                  review.remote !== ctx.remote ||
                  review.provider !== service.provider ||
                  review.account !== service.account ||
                  review.bindingId !== (service.bindingId ?? '') ||
                  review.draftId !== request.draftId
                )
                  throw new CapabilityError(
                    'BAD_REQUEST',
                    'Review does not match this provider, account and draft',
                  )
                request.expectedFingerprint = review.fingerprint
              }
              await askBeforeSend(ctx, 'mail.send')
              ctx.assertCurrent?.()
              const changed = await host.providerAvailability(
                entry.kind,
                service.provider,
                service.account,
                service.bindingId,
              )
              if (changed) throw providerFailure(changed, operation)
            }
            const result = await execute(
              host,
              entry.kind,
              service.provider,
              service.account,
              operation,
              request,
              service.bindingId,
            ).catch(() => {
              throw providerFailure(
                {
                  code: isProviderWrite(operation) ? 'uncertain' : 'offline',
                  message: 'Provider operation failed',
                },
                operation,
              )
            })
            if (!result.ok) throw providerFailure(result.error, operation)
            return { ...result, value: fence(result.value, entry.kind) }
          },
          text: (result) => JSON.stringify(result, null, 2),
        }),
      ]
    }),
  )
}

async function execute(
  host: PluginCtx,
  kind: Kind,
  provider: string,
  account: string,
  operation: string,
  request: Record<string, unknown>,
  bindingId?: string,
) {
  if (kind === 'mail') {
    if (operation === 'folders' || operation === 'labels')
      return host.executeProvider(
        'mail',
        provider,
        account,
        operation,
        request as ProviderRequest<'mail', 'folders' | 'labels'>,
        undefined,
        bindingId,
      )
    if (operation === 'threads')
      return host.executeProvider(
        'mail',
        provider,
        account,
        'threads',
        request as ProviderRequest<'mail', 'threads'>,
        undefined,
        bindingId,
      )
    if (operation === 'messages')
      return host.executeProvider(
        'mail',
        provider,
        account,
        'messages',
        request as ProviderRequest<'mail', 'messages'>,
        undefined,
        bindingId,
      )
    if (operation === 'createDraft')
      return host.executeProvider(
        'mail',
        provider,
        account,
        'createDraft',
        request as ProviderRequest<'mail', 'createDraft'>,
        undefined,
        bindingId,
      )
    if (operation === 'updateDraft')
      return host.executeProvider(
        'mail',
        provider,
        account,
        'updateDraft',
        request as ProviderRequest<'mail', 'updateDraft'>,
        undefined,
        bindingId,
      )
    if (operation === 'reviewDraft')
      return host.executeProvider(
        'mail',
        provider,
        account,
        'reviewDraft',
        request as ProviderRequest<'mail', 'reviewDraft'>,
        undefined,
        bindingId,
      )
    if (operation === 'send')
      return host.executeProvider(
        'mail',
        provider,
        account,
        'send',
        request as ProviderRequest<'mail', 'send'>,
        undefined,
        bindingId,
      )
    if (operation === 'triage')
      return host.executeProvider(
        'mail',
        provider,
        account,
        'triage',
        request as ProviderRequest<'mail', 'triage'>,
        undefined,
        bindingId,
      )
  }
  if (kind === 'calendar') {
    if (operation === 'calendars')
      return host.executeProvider(
        'calendar',
        provider,
        account,
        'calendars',
        request as ProviderRequest<'calendar', 'calendars'>,
        undefined,
        bindingId,
      )
    if (operation === 'events')
      return host.executeProvider(
        'calendar',
        provider,
        account,
        'events',
        request as ProviderRequest<'calendar', 'events'>,
        undefined,
        bindingId,
      )
  }
  if (kind === 'contacts') {
    if (operation === 'addressBooks')
      return host.executeProvider(
        'contacts',
        provider,
        account,
        'addressBooks',
        request as ProviderRequest<'contacts', 'addressBooks'>,
        undefined,
        bindingId,
      )
    if (operation === 'contacts')
      return host.executeProvider(
        'contacts',
        provider,
        account,
        'contacts',
        request as ProviderRequest<'contacts', 'contacts'>,
        undefined,
        bindingId,
      )
  }
  throw new CapabilityError('BAD_REQUEST', 'Unsupported operation')
}

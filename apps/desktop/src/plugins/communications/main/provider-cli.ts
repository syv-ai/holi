import { fenceUntrusted, type UntrustedSource } from '@holi/shared'
import {
  cap,
  CapabilityError,
  paramsObject,
  type CapabilityContext,
  type PluginCtx,
} from '../../../main/plugin-api'
import type { ProviderServiceKind } from '@holi/shared'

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
    flags?: readonly string[]
    summary: string
    stdin?: string
    stdinOnDash?: true
  }
  request(params: Record<string, unknown>): Record<string, unknown>
  outgoing?: true
}

const source: Record<Kind, UntrustedSource> = {
  mail: 'mail',
  calendar: 'calendar',
  contacts: 'mail',
}

const operations: readonly CliOperation[] = [
  {
    kind: 'mail',
    operation: 'folders',
    cli: { args: [], values: ['provider', 'account'], summary: 'list mail folders' },
    request: () => ({}),
  },
  {
    kind: 'mail',
    operation: 'labels',
    cli: { args: [], values: ['provider', 'account'], summary: 'list mail labels' },
    request: () => ({}),
  },
  {
    kind: 'mail',
    operation: 'threads',
    verb: 'search',
    cli: {
      args: [],
      values: ['provider', 'account', 'folder', 'query', 'cursor', 'limit'],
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
    cli: { args: ['thread'], values: ['provider', 'account'], summary: 'read a mail thread' },
    request: (p) => ({ threadId: p.thread }),
  },
  {
    kind: 'mail',
    operation: 'createDraft',
    verb: 'draft',
    cli: {
      args: [],
      values: ['provider', 'account'],
      summary: 'create a mail draft from a JSON draft on stdin',
      stdin: 'body',
    },
    request: (p) => ({ draft: parseJson(p.body, 'draft') }),
  },
  {
    kind: 'mail',
    operation: 'send',
    cli: {
      args: [],
      values: ['provider', 'account'],
      flags: ['draft'],
      summary: 'send the JSON draft on stdin, with the person’s existing consent',
      stdin: 'body',
    },
    request: (p) => ({ draft: parseJson(p.body, 'draft') }),
    outgoing: true,
  },
  {
    kind: 'mail',
    operation: 'triage',
    cli: {
      args: ['thread', 'action'],
      values: ['provider', 'account'],
      summary: 'change a thread: archive, restore, trash, untrash, read, unread, star or unstar',
    },
    request: (p) => ({ threadId: p.thread, action: p.action }),
  },
  {
    kind: 'calendar',
    operation: 'calendars',
    cli: { args: [], values: ['provider', 'account'], summary: 'list calendars' },
    request: () => ({}),
  },
  {
    kind: 'calendar',
    operation: 'events',
    verb: 'agenda',
    cli: {
      args: ['calendar'],
      values: ['provider', 'account', 'from', 'to', 'cursor', 'limit'],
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
    cli: { args: [], values: ['provider', 'account'], summary: 'list contact address books' },
    request: () => ({}),
  },
  {
    kind: 'contacts',
    operation: 'contacts',
    verb: 'list',
    cli: {
      args: ['address-book'],
      values: ['provider', 'account', 'cursor', 'limit'],
      summary: 'list contacts in an address book',
    },
    request: (p) => ({
      addressBookId: p['address-book'],
      ...(p.cursor === undefined ? {} : { cursor: p.cursor }),
      ...(p.limit === undefined ? {} : { limit: Number(p.limit) }),
    }),
  },
]

function parseJson(value: unknown, name: string): unknown {
  if (typeof value !== 'string') throw new CapabilityError('BAD_REQUEST', `${name} is required`)
  try {
    return JSON.parse(value)
  } catch {
    throw new CapabilityError('BAD_REQUEST', `${name} must be valid JSON`)
  }
}

function fence(value: unknown, kind: Kind): unknown {
  if (Array.isArray(value)) return value.map((item) => fence(item, kind))
  if (value === null || typeof value !== 'object') return value
  const textFields = new Set([
    'name',
    'title',
    'subject',
    'body',
    'bodyText',
    'text',
    'snippet',
    'description',
    'summary',
    'from',
    'to',
    'email',
    'displayName',
    'location',
  ])
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      typeof child === 'string' && textFields.has(key)
        ? fenceUntrusted(child, source[kind])
        : fence(child, kind),
    ]),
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

function listFor(host: PluginCtx, kind: Kind) {
  return kind === 'mail'
    ? host.mailProviders()
    : kind === 'calendar'
      ? host.calendarProviders()
      : host.contactProviders()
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
            const selector = providerSelector(params)
            const services = await listFor(host, entry.kind)
            const matches = services.filter(
              (service) =>
                (selector.provider === undefined || service.provider === selector.provider) &&
                (selector.account === undefined || service.account === selector.account),
            )
            if (matches.length === 0) {
              throw new CapabilityError(
                'UNAVAILABLE',
                `No connected ${entry.kind} provider matches this selection; connect or select an account explicitly`,
              )
            }
            if (matches.length !== 1) {
              throw new CapabilityError(
                'BAD_REQUEST',
                `More than one ${entry.kind} account matches; pass --provider and --account`,
              )
            }
            const service = matches[0]!
            const drafting = entry.outgoing === true && params.draft === 'true'
            const operation = drafting ? 'createDraft' : entry.operation
            if (!service.operations.includes(operation as never)) {
              throw new CapabilityError(
                'UNAVAILABLE',
                `${operation} is unavailable for the selected ${entry.kind} account`,
              )
            }
            if (entry.outgoing && !drafting) await askBeforeSend(ctx, 'mail.send')
            const request = entry.request(params)
            const result = await host.executeProvider(
              entry.kind,
              service.provider,
              service.account,
              operation as never,
              request as never,
            )
            if (result.ok) return { ...result, value: fence(result.value, entry.kind) }
            return {
              ...result,
              error: {
                ...result.error,
                message: fenceUntrusted(result.error.message, source[entry.kind]),
              },
            }
          },
          text: (result) => JSON.stringify(result, null, 2),
        }),
      ]
    }),
  )
}

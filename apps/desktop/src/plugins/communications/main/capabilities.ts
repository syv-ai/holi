import { cap, noParams, paramsObject, stringParam, type PluginCtx } from '../../../main/plugin-api'
import type { ProviderOperation, ProviderServiceKind } from '@holi/shared'

export const COMMUNICATIONS_NAMESPACES = ['communications', 'mail', 'calendar', 'contacts'] as const

const operations: Record<ProviderServiceKind, readonly string[]> = {
  mail: [
    'folders',
    'threads',
    'messages',
    'labels',
    'createDraft',
    'send',
    'triage',
    'historyCheckpoint',
    'historyChanges',
  ],
  calendar: ['calendars', 'events', 'createEvent', 'updateEvent', 'deleteEvent'],
  contacts: ['contacts', 'addressBooks'],
}

type Request = Record<string, unknown>

function object(value: unknown): value is Request {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requiredString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function strings(value: unknown): boolean {
  return Array.isArray(value) && value.every(requiredString)
}

function validDraft(value: unknown): boolean {
  if (!object(value)) return false
  const addresses = (items: unknown) =>
    Array.isArray(items) && items.every((item) => object(item) && requiredString(item.address))
  return (
    addresses(value.to) &&
    addresses(value.cc) &&
    addresses(value.bcc) &&
    typeof value.subject === 'string' &&
    typeof value.bodyText === 'string' &&
    Array.isArray(value.attachments) &&
    value.attachments.every(
      (attachment) =>
        object(attachment) && requiredString(attachment.id) && requiredString(attachment.parentId),
    ) &&
    optionalString(value.threadId)
  )
}

function validEvent(value: unknown): boolean {
  if (!object(value)) return false
  return (
    requiredString(value.title) &&
    object(value.time) &&
    Array.isArray(value.attendees) &&
    value.attendees.every((attendee) => object(attendee) && requiredString(attendee.address)) &&
    (value.recurrence === undefined || strings(value.recurrence)) &&
    (value.status === undefined ||
      value.status === 'confirmed' ||
      value.status === 'tentative' ||
      value.status === 'cancelled')
  )
}

function validEventTarget(request: Request): boolean {
  return (
    requiredString(request.calendarId) &&
    requiredString(request.eventId) &&
    optionalString(request.recurrenceId) &&
    optionalString(request.expectedRevision)
  )
}

export function validRequest(
  kind: ProviderServiceKind,
  operation: string,
  value: unknown,
): boolean {
  if (!object(value)) return false
  if (kind === 'mail') {
    switch (operation) {
      case 'folders':
      case 'labels':
      case 'historyCheckpoint':
        return Object.keys(value).length === 0
      case 'threads':
        return (
          optionalString(value.folderId) &&
          optionalString(value.query) &&
          optionalString(value.cursor) &&
          (value.limit === undefined || (Number.isInteger(value.limit) && Number(value.limit) > 0))
        )
      case 'messages':
        return requiredString(value.threadId)
      case 'createDraft':
        return validDraft(value.draft)
      case 'send':
        return (
          (requiredString(value.draftId) && value.draft === undefined) ||
          (value.draftId === undefined && validDraft(value.draft))
        )
      case 'triage':
        return (
          requiredString(value.threadId) &&
          ['archive', 'restore', 'trash', 'untrash', 'read', 'unread', 'star', 'unstar'].includes(
            String(value.action),
          )
        )
      case 'historyChanges':
        return requiredString(value.checkpoint) && optionalString(value.cursor)
      default:
        return false
    }
  }
  if (kind === 'calendar') {
    switch (operation) {
      case 'calendars':
        return Object.keys(value).length === 0
      case 'events':
        return (
          requiredString(value.calendarId) &&
          requiredString(value.from) &&
          requiredString(value.to) &&
          optionalString(value.cursor) &&
          (value.limit === undefined || (Number.isInteger(value.limit) && Number(value.limit) > 0))
        )
      case 'createEvent':
        return requiredString(value.calendarId) && validEvent(value.event)
      case 'updateEvent':
        return validEventTarget(value) && object(value.event)
      case 'deleteEvent':
        return validEventTarget(value)
      default:
        return false
    }
  }
  if (operation === 'addressBooks') return Object.keys(value).length === 0
  return (
    operation === 'contacts' &&
    requiredString(value.addressBookId) &&
    optionalString(value.cursor) &&
    (value.limit === undefined || (Number.isInteger(value.limit) && Number(value.limit) > 0))
  )
}

function operationParam(raw: unknown) {
  const p = paramsObject(raw)
  const kind = stringParam(p, 'kind') as ProviderServiceKind
  const provider = stringParam(p, 'provider')
  const account = stringParam(p, 'account')
  const operation = stringParam(p, 'operation')
  if (!Object.hasOwn(operations, kind) || !operations[kind].includes(operation)) {
    throw new Error('Unsupported provider operation')
  }
  if (!validRequest(kind, operation, p.request)) {
    throw new Error('Invalid provider request')
  }
  return { kind, provider, account, operation, request: p.request as Request }
}

export function communicationsCapabilities(host: PluginCtx) {
  return {
    'communications.list': cap({
      doors: ['ui'] as const,
      params: noParams,
      run: async () => [
        ...(await host.mailProviders()),
        ...(await host.calendarProviders()),
        ...(await host.contactProviders()),
      ],
    }),
    'communications.execute': cap({
      doors: ['ui'] as const,
      params: operationParam,
      run: async (_ctx, input) => {
        const p = operationParam(input)
        const service =
          p.kind === 'mail'
            ? (await host.mailProviders()).find(
                (item) => item.provider === p.provider && item.account === p.account,
              )
            : p.kind === 'calendar'
              ? (await host.calendarProviders()).find(
                  (item) => item.provider === p.provider && item.account === p.account,
                )
              : (await host.contactProviders()).find(
                  (item) => item.provider === p.provider && item.account === p.account,
                )
        if (
          !service ||
          !service.operations.includes(p.operation as ProviderOperation<typeof p.kind>)
        ) {
          return {
            ok: false,
            error: { code: 'unsupported', message: 'Operation unavailable for this account' },
          }
        }
        return host.executeProvider(
          p.kind,
          p.provider,
          p.account,
          p.operation as never,
          p.request as never,
        )
      },
    }),
  }
}

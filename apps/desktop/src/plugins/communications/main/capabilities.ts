import { cap, noParams, paramsObject, stringParam, type PluginCtx } from '../../../main/plugin-api'
import type { ProviderOperation, ProviderOperationError, ProviderServiceKind } from '@holi/shared'

export const COMMUNICATIONS_NAMESPACES = ['communications', 'mail', 'calendar', 'contacts'] as const

const operations: Record<ProviderServiceKind, readonly string[]> = {
  mail: [
    'folders',
    'threads',
    'messages',
    'labels',
    'createDraft',
    'updateDraft',
    'send',
    'triage',
    'historyCheckpoint',
    'historyChanges',
  ],
  calendar: ['calendars', 'events', 'createEvent', 'updateEvent', 'deleteEvent', 'respondEvent'],
  contacts: ['suggestions', 'contacts', 'addressBooks'],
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
    optionalString(value.threadId) &&
    (value.replyToMessageId === undefined ||
      (requiredString(value.threadId) && requiredString(value.replyToMessageId)))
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
      case 'updateDraft':
        return (
          requiredString(value.draftId) &&
          object(value.draft) &&
          !('attachments' in value.draft) &&
          !('threadId' in value.draft) &&
          validDraft({ ...value.draft, attachments: [] })
        )
      case 'reviewDraft':
        return requiredString(value.draftId)
      case 'send':
        return (
          (requiredString(value.draftId) &&
            value.draft === undefined &&
            optionalString(value.expectedFingerprint)) ||
          (value.draftId === undefined &&
            validDraft(value.draft) &&
            value.expectedFingerprint === undefined)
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
      case 'respondEvent':
        return (
          validEventTarget(value) &&
          (value.response === 'accept' ||
            value.response === 'tentative' ||
            value.response === 'decline')
        )
      default:
        return false
    }
  }
  if (operation === 'addressBooks') return Object.keys(value).length === 0
  if (operation === 'suggestions')
    return (
      typeof value.query === 'string' && value.query.trim().length > 0 && value.query.length <= 120
    )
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
  const bindingId = p.bindingId === undefined ? undefined : stringParam(p, 'bindingId')
  return {
    kind,
    provider,
    account,
    operation,
    request: p.request as Request,
    ...(bindingId === undefined ? {} : { bindingId }),
  }
}

export function communicationsCapabilities(host: PluginCtx) {
  return {
    'communications.selections': cap({
      doors: ['ui'] as const,
      params: noParams,
      run: async () => host.communicationsSelections(),
    }),
    'communications.select': cap({
      doors: ['ui'] as const,
      params: (raw) => {
        const p = paramsObject(raw)
        const kind = stringParam(p, 'kind') as ProviderServiceKind
        if (!Object.hasOwn(operations, kind)) throw new Error('Invalid service kind')
        const selection = p.selection
        if (
          selection !== null &&
          (!object(selection) ||
            !requiredString(selection.provider) ||
            !requiredString(selection.account) ||
            (selection.bindingId !== undefined && !requiredString(selection.bindingId)))
        )
          throw new Error('Invalid provider selection')
        return {
          kind,
          selection: selection as { provider: string; account: string; bindingId?: string } | null,
        }
      },
      run: async (_ctx, input) => {
        const kindProviders =
          input.kind === 'mail'
            ? await host.mailProviders()
            : input.kind === 'calendar'
              ? await host.calendarProviders()
              : await host.contactProviders()
        if (
          input.selection &&
          !kindProviders.some(
            (service) =>
              service.provider === input.selection!.provider &&
              service.account === input.selection!.account,
          )
        )
          throw new Error('Provider service unavailable')
        return host.selectCommunication(input.kind, input.selection)
      },
    }),
    'communications.availability': cap({
      doors: ['ui'] as const,
      params: noParams,
      run: async () => {
        const selections = await host.communicationsSelections()
        const unavailable: Partial<Record<ProviderServiceKind, ProviderOperationError>> = {}
        for (const kind of Object.keys(operations) as ProviderServiceKind[]) {
          const selection = selections[kind]
          if (!selection) continue
          const error = await host.providerAvailability(
            kind,
            selection.provider,
            selection.account,
            selection.bindingId,
          )
          if (error) unavailable[kind] = error
        }
        return unavailable
      },
    }),
    'communications.list': cap({
      doors: ['ui'] as const,
      params: noParams,
      run: async () => [
        ...(await host.mailProviders(true)),
        ...(await host.calendarProviders(true)),
        ...(await host.contactProviders(true)),
      ],
    }),
    'communications.execute': cap({
      doors: ['ui'] as const,
      params: operationParam,
      run: async (_ctx, input) => {
        const p = operationParam(input)
        const service =
          p.kind === 'mail'
            ? (await host.mailProviders(true)).find(
                (item) =>
                  item.provider === p.provider &&
                  item.account === p.account &&
                  (p.bindingId === undefined || item.bindingId === p.bindingId),
              )
            : p.kind === 'calendar'
              ? (await host.calendarProviders(true)).find(
                  (item) =>
                    item.provider === p.provider &&
                    item.account === p.account &&
                    (p.bindingId === undefined || item.bindingId === p.bindingId),
                )
              : (await host.contactProviders(true)).find(
                  (item) =>
                    item.provider === p.provider &&
                    item.account === p.account &&
                    (p.bindingId === undefined || item.bindingId === p.bindingId),
                )
        if (!service) {
          const error = await host.providerAvailability(p.kind, p.provider, p.account, p.bindingId)
          return {
            ok: false,
            error: error ?? {
              code: 'unsupported',
              message: 'Provider service is unavailable',
            },
          }
        }
        if (!service.operations.includes(p.operation as ProviderOperation<typeof p.kind>)) {
          return {
            ok: false,
            error: { code: 'unsupported', message: 'Operation unavailable for this account' },
          }
        }
        return p.bindingId
          ? host.executeProvider(
              p.kind,
              p.provider,
              p.account,
              p.operation as never,
              p.request as never,
              undefined,
              p.bindingId,
            )
          : host.executeProvider(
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

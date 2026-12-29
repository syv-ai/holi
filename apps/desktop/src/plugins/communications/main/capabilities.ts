import { cap, noParams, paramsObject, stringParam, type PluginCtx } from '../../../main/plugin-api'
import type { ProviderOperation, ProviderServiceKind } from '@holi/shared'

export const COMMUNICATIONS_NAMESPACES = ['communications'] as const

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

function operationParam(raw: unknown) {
  const p = paramsObject(raw)
  const kind = stringParam(p, 'kind') as ProviderServiceKind
  const provider = stringParam(p, 'provider')
  const account = stringParam(p, 'account')
  const operation = stringParam(p, 'operation')
  if (!Object.hasOwn(operations, kind) || !operations[kind].includes(operation)) {
    throw new Error('Unsupported provider operation')
  }
  if (p.request === null || typeof p.request !== 'object' || Array.isArray(p.request)) {
    throw new Error('Provider request must be an object')
  }
  return { kind, provider, account, operation, request: p.request as Record<string, unknown> }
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
      run: async (_ctx, p) => {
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

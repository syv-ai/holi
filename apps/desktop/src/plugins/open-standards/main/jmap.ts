import type { ResourceScope } from '@holi/shared'
import { ProviderSyncError } from '../../../main/plugin-api'
import type {
  PluginCtx,
  ProviderOperationErrorCode,
  ProviderRegistration,
} from '../../../main/plugin-api'

export interface JmapClient {
  maxObjectsInGet: number
  maxObjectsInSet: number
  call<T>(method: string, args: Record<string, unknown>, signal: AbortSignal): Promise<T>
}

export interface JmapProvider {
  scope: ResourceScope
  bindingId: string
  ctx: Pick<
    PluginCtx,
    'providerSyncRead' | 'refreshProviderSync' | 'providerSyncPending' | 'setProviderSyncPending'
  >
  client: JmapClient
  writable: boolean
  submission: boolean
  maxMailboxesPerEmail?: number
}

export type MailHandlers = ProviderRegistration<'mail'>['operations']

export class JmapError extends ProviderSyncError {
  constructor(
    readonly type: string,
    readonly code: ProviderOperationErrorCode = 'unavailable',
    message = 'JMAP request failed',
    readonly retryAfterMs?: number,
  ) {
    super({ code, message: message, retryAfterMs })
  }
}

export async function result<T>(run: () => Promise<T>) {
  try {
    return { ok: true as const, value: await run() }
  } catch (error) {
    const failure =
      error instanceof JmapError
        ? error
        : error instanceof ProviderSyncError
          ? error.error
          : new JmapError('unknown')
    return {
      ok: false as const,
      error: {
        code: failure.code,
        message: failure.message,
        ...('retryAfterMs' in failure && failure.retryAfterMs !== undefined
          ? { retryAfterMs: failure.retryAfterMs }
          : {}),
      },
    }
  }
}

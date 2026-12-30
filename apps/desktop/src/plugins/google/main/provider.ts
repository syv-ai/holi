import type {
  ProviderHandler,
  ProviderOperation,
  ProviderOperationError,
  ProviderRequest,
  ProviderServiceKind,
  ProviderValue,
  ResourceScope,
} from '../../../main/plugin-api'
import { GoogleApiError, GoogleResourceTimeoutError, GoogleWriteUncertainError } from './api'
import type { GoogleApi } from './api'

export interface GoogleProvider {
  pending?: Set<Promise<unknown>>
  scope: ResourceScope
  api(signal: AbortSignal): GoogleApi
}

export function googleOperation<K extends ProviderServiceKind, O extends ProviderOperation<K>>(
  provider: GoogleProvider,
  run: (
    api: GoogleApi,
    request: ProviderRequest<K, O>,
    signal: AbortSignal,
  ) => Promise<ProviderValue<K, O>>,
): ProviderHandler<K, O> {
  return async (request, signal) => {
    try {
      if (signal.aborted) throw signal.reason
      const operation = run(provider.api(signal), request, signal)
      provider.pending?.add(operation)
      try {
        return { ok: true, value: await operation }
      } finally {
        provider.pending?.delete(operation)
      }
    } catch (error) {
      return { ok: false, error: safeProviderError(error, signal) }
    }
  }
}

function safeProviderError(error: unknown, signal: AbortSignal): ProviderOperationError {
  if (signal.aborted) return { code: 'unavailable', message: 'The operation was cancelled.' }
  if (error instanceof GoogleResourceTimeoutError)
    return { code: 'offline', message: 'Google is temporarily unavailable.' }
  if (error instanceof GoogleWriteUncertainError)
    return {
      code: 'uncertain',
      message: 'Google may have completed this write. Check its result before trying again.',
    }
  if (error instanceof GoogleApiError) {
    if (
      error.code === 'unknown' &&
      (error.status === 0 || error.status === 408 || error.status >= 500)
    )
      return { code: 'offline', message: 'Google is temporarily unavailable.' }
    if (error.code === 'rate-limit')
      return {
        code: 'rate-limited',
        message: 'Google is temporarily rate-limiting requests.',
        ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
      }
    if (error.code === 'reconnect' || error.status === 401)
      return { code: 'revoked', message: 'Reconnect the Google account to continue.' }
    if (error.code === 'scope' || error.status === 403)
      return {
        code: 'permission-denied',
        message: 'This Google permission was not granted. Review the account permissions.',
      }
    if (error.status === 404)
      return { code: 'not-found', message: 'The Google resource was not found.' }
    return { code: 'unavailable', message: 'Google could not complete the request.' }
  }
  return { code: 'unavailable', message: 'Google could not complete the request.' }
}

import type {
  ProviderHandler,
  ProviderOperation,
  ProviderOperationError,
  ProviderRequest,
  ProviderServiceKind,
  ProviderValue,
  ResourceScope,
} from '../../../main/plugin-api'
import { GoogleApiError } from './api'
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
  if (error instanceof GoogleApiError) {
    if (error.code === 'rate-limit')
      return { code: 'rate-limited', message: 'Google is temporarily rate-limiting requests.' }
    if (
      error.code === 'scope' ||
      error.code === 'reconnect' ||
      error.status === 401 ||
      error.status === 403
    )
      return {
        code: 'permission-denied',
        message: 'Reconnect the Google account or grant permission.',
      }
    if (error.status === 404)
      return { code: 'not-found', message: 'The Google resource was not found.' }
    return { code: 'unavailable', message: 'Google could not complete the request.' }
  }
  return { code: 'unavailable', message: 'Google could not complete the request.' }
}

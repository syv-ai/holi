import { RESUME_BODY_BYTES } from './production-model-transport.mjs'

export function hasProductionClaudeTurnReceipt({
  requests,
  completedCount,
  pendingCompletionCount,
  validationOutcome,
  cancelled,
}) {
  if (typeof cancelled !== 'boolean') return false
  if (!Array.isArray(requests) || requests.length !== 1) return false
  const [request] = requests
  return (
    request?.method === 'POST' &&
    request.path === '/v1/messages' &&
    Number.isInteger(request.bytes) &&
    request.bytes > 0 &&
    request.bytes <= RESUME_BODY_BYTES &&
    request.completion === 'complete' &&
    request.admitted === true &&
    pendingCompletionCount === 0 &&
    request.generation === (cancelled ? 'cancelled' : 'completed') &&
    completedCount === (cancelled ? 0 : 1) &&
    validationOutcome === (cancelled ? 'incomplete' : 'complete')
  )
}

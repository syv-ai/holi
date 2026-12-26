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
  const predicates = request?.claudeRequestShape?.predicates
  return (
    request?.method === 'POST' &&
    request.path === '/v1/messages' &&
    Number.isInteger(request.bytes) &&
    request.bytes > 0 &&
    request.bytes <= RESUME_BODY_BYTES &&
    request.completion === 'complete' &&
    request.admitted === true &&
    predicates?.method === true &&
    predicates.path === true &&
    typeof predicates.betaRouteAlias === 'boolean' &&
    predicates.bodyObject === true &&
    predicates.stream === true &&
    predicates.model === true &&
    predicates.maxTokens === true &&
    predicates.messagesArray === true &&
    predicates.messageCount === true &&
    predicates.roles === true &&
    predicates.contentShape === true &&
    predicates.exactPrompt === true &&
    predicates.systemShape === true &&
    pendingCompletionCount === 0 &&
    request.generation === (cancelled ? 'cancelled' : 'completed') &&
    completedCount === (cancelled ? 0 : 1) &&
    validationOutcome === (cancelled ? 'incomplete' : 'complete')
  )
}

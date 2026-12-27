import {
  MAX_CLAUDE_CONTENT_BLOCK_SAMPLE,
  MAX_COMPLETION_PROMPT_LENGTH,
  RESUME_BODY_BYTES,
} from './production-model-transport.mjs'

const MINIMUM_REQUEST_BYTES = Buffer.byteLength(
  '{"model":"x","max_tokens":1,"stream":true,"messages":[{"role":"user","content":""}]}',
)
const SYSTEM_FIELD_BYTES = Buffer.byteLength(',"system":""')
const EMPTY_TEXT_BLOCK_BYTES = Buffer.byteLength('{"type":"text","text":""}')

function blockOverhead(count) {
  return count * EMPTY_TEXT_BLOCK_BYTES + Math.max(0, count - 1)
}

function validTextBlockSample(blockCount, blocks, textLength, bytes) {
  if (
    !Number.isSafeInteger(blockCount) ||
    blockCount < 0 ||
    blockOverhead(blockCount) > bytes ||
    !Array.isArray(blocks) ||
    blocks.length !== Math.min(blockCount, MAX_CLAUDE_CONTENT_BLOCK_SAMPLE)
  )
    return false
  let sampledLength = 0
  for (let index = 0; index < blocks.length; index++) {
    if (!Object.hasOwn(blocks, index)) return false
    const block = blocks[index]
    if (
      !block ||
      block.type !== 'text' ||
      !Number.isSafeInteger(block.textLength) ||
      block.textLength < 0
    )
      return false
    sampledLength += block.textLength
  }
  if (blockOverhead(blockCount) + (textLength ?? sampledLength) > bytes) return false
  if (textLength === null) return true
  return blockCount > MAX_CLAUDE_CONTENT_BLOCK_SAMPLE
    ? sampledLength <= textLength
    : sampledLength === textLength
}

function validSystemContent({ systemType, systemLength, systemBlockCount, systemBlocks }, bytes) {
  if (bytes < 0) return false
  if (systemType !== 'undefined') bytes -= SYSTEM_FIELD_BYTES
  if (systemType === 'object')
    return (
      systemLength === null && validTextBlockSample(systemBlockCount, systemBlocks, null, bytes)
    )
  if (systemBlockCount !== null || systemBlocks !== null) return false
  if (systemType === 'undefined') return systemLength === null
  return (
    systemType === 'string' &&
    Number.isSafeInteger(systemLength) &&
    systemLength >= 0 &&
    systemLength <= bytes
  )
}

function validUserContent(content, bytes) {
  if (!content || typeof content !== 'object') return false
  if (
    !Number.isSafeInteger(content.textLength) ||
    content.textLength < 1 ||
    content.textLength > Math.min(bytes, MAX_COMPLETION_PROMPT_LENGTH)
  )
    return false
  if (content.contentType === 'string')
    return content.blockCount === null && content.blocks === null
  if (content.contentType !== 'array' || content.blockCount === 0) return false
  return validTextBlockSample(content.blockCount, content.blocks, content.textLength, bytes)
}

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
  const {
    stream,
    modelType,
    maxTokensType,
    predicates,
    messageCount,
    roles,
    expectedPromptUserIndex,
    userContent,
  } = request?.claudeRequestShape ?? {}
  return (
    request?.method === 'POST' &&
    request.path === '/v1/messages' &&
    Number.isInteger(request.bytes) &&
    request.bytes > 0 &&
    request.bytes <= RESUME_BODY_BYTES &&
    request.completion === 'complete' &&
    request.admitted === true &&
    stream === true &&
    modelType === 'string' &&
    maxTokensType === 'number' &&
    messageCount === 1 &&
    Array.isArray(roles) &&
    roles.length === 1 &&
    roles[0] === 'user' &&
    expectedPromptUserIndex === 0 &&
    Array.isArray(userContent) &&
    userContent.length === 1 &&
    userContent[0]?.exactExpectedPrompt === true &&
    userContent[0].containsExpectedPrompt === true &&
    validUserContent(userContent[0], request.bytes) &&
    validSystemContent(
      request.claudeRequestShape,
      request.bytes -
        MINIMUM_REQUEST_BYTES -
        userContent[0].textLength -
        blockOverhead(userContent[0].blockCount ?? 0),
    ) &&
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

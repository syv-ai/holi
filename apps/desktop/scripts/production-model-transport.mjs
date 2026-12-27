import { isUtf8 } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { createServer, ServerResponse } from 'node:http'

const MAX_REQUEST_BYTES = 1024 * 1024
const MAX_WIRE_BYTES = 1024 * 1024
export const RESUME_BODY_BYTES = 65536
export const MAX_COMPLETION_PROMPT_LENGTH = 4096
export const MAX_CLAUDE_CONTENT_BLOCK_SAMPLE = 64
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.every(
          (part) =>
            part &&
            ['input_text', 'output_text', 'text'].includes(part.type) &&
            typeof part.text === 'string',
        )
        ? content.map((part) => part.text).join('')
        : null
      : ''
const MODEL = 'gpt-5.1-codex-mini'
const PROMPT = 'Holi synthetic job notification fixture'
const ANSWER = 'Synthetic local job completed.'

function sanitizedRoute(target) {
  try {
    const pathname = target.startsWith('/') ? target.split(/[?#]/, 1)[0] : new URL(target).pathname
    const route =
      pathname.match(
        /(?:\/v1)?\/(?:responses|chat\/completions|messages|generate(?:content)?)(?=\/|$)/i,
      ) ?? pathname.match(/(?:\/v1)?\/models(?=\/|$)/i)
    return route?.[0].toLowerCase() ?? '<other>'
  } catch {
    return '<other>'
  }
}

function validFixture(fixture) {
  return (
    fixture &&
    fixture.model === MODEL &&
    fixture.prompt === PROMPT &&
    fixture.answer === ANSWER &&
    Number.isInteger(fixture.maxRequests) &&
    fixture.maxRequests >= 1 &&
    fixture.maxRequests <= 2 &&
    typeof fixture.hold === 'boolean'
  )
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
const NAMESPACE_FIELDS = ['type', 'name', 'description', 'tools']

function validDeclaration(declaration) {
  return (
    declaration &&
    typeof declaration === 'object' &&
    !Array.isArray(declaration) &&
    typeof declaration.name === 'string' &&
    IDENTIFIER.test(declaration.name) &&
    (declaration.type === 'function' ||
      (declaration.type === 'custom' &&
        declaration.name === 'apply_patch' &&
        declaration.format?.type === 'grammar' &&
        declaration.format.syntax === 'lark' &&
        typeof declaration.format.definition === 'string'))
  )
}

function toolRefusal(tools) {
  if (tools === undefined) return undefined
  if (!Array.isArray(tools)) return 'not-array'
  if (tools.length > 32) return 'count'
  let count = 0
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return 'not-object'
    if (tool.type === 'namespace') {
      if (typeof tool.name !== 'string' || !IDENTIFIER.test(tool.name)) return 'identifier'
      if (!Array.isArray(tool.tools)) return 'not-array'
      if (Object.keys(tool).some((key) => !NAMESPACE_FIELDS.includes(key)))
        return 'unsupported-type'
      count += tool.tools.length
      if (count > 32) return 'count'
      for (const nested of tool.tools) {
        if (!nested || typeof nested !== 'object' || Array.isArray(nested)) return 'not-object'
        if (nested.type === 'namespace') return 'nested-namespace'
        if (nested.type !== 'function' && nested.type !== 'custom') return 'unsupported-type'
        if (!validDeclaration(nested)) return 'identifier'
      }
      continue
    }
    if (tool.type !== 'function' && tool.type !== 'custom') return 'unsupported-type'
    if (!validDeclaration(tool)) return 'identifier'
    count++
  }
  return count > 32 ? 'count' : undefined
}

function inputRefusal(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > 128) return 'input-array'
  let containsPrompt = false
  for (const message of input) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return 'message-object'
    if (!['system', 'developer', 'user', 'assistant'].includes(message.role)) return 'role'
    if (!Array.isArray(message.content) || message.content.length === 0) return 'content-array'
    if (message.type !== undefined && message.type !== 'message') return 'message-type'
    if (
      Object.keys(message).some(
        (key) =>
          ![
            'type',
            'role',
            'content',
            'id',
            'status',
            'phase',
            'internal_chat_message_metadata_passthrough',
          ].includes(key),
      )
    )
      return 'message-fields'
    if (message.id !== undefined && (typeof message.id !== 'string' || message.id.length > 256))
      return 'message-id'
    if (
      message.status !== undefined &&
      !['in_progress', 'completed', 'incomplete'].includes(message.status)
    )
      return 'message-status'
    if (
      message.phase !== undefined &&
      !['commentary', 'partial_answer', 'final_answer'].includes(message.phase)
    )
      return 'message-phase'
    const metadata = message.internal_chat_message_metadata_passthrough
    if (metadata !== undefined) {
      let metadataLength
      try {
        metadataLength = JSON.stringify(metadata).length
      } catch {
        return 'message-metadata'
      }
      if (
        !metadata ||
        typeof metadata !== 'object' ||
        Array.isArray(metadata) ||
        metadataLength > 4096 ||
        Object.keys(metadata).some(
          (key) =>
            !['turn_id', 'create_time', 'content_item_kinds', 'content_item_metadata'].includes(
              key,
            ),
        ) ||
        (metadata.turn_id !== undefined &&
          (typeof metadata.turn_id !== 'string' || metadata.turn_id.length > 256)) ||
        (metadata.create_time !== undefined && !Number.isFinite(metadata.create_time)) ||
        ['content_item_kinds', 'content_item_metadata'].some(
          (key) =>
            metadata[key] !== undefined &&
            (!Array.isArray(metadata[key]) || metadata[key].length > 128),
        )
      )
        return 'message-metadata'
    }
    for (const part of message.content) {
      if (!part || typeof part !== 'object' || Array.isArray(part)) return 'part-object'
      if (part.type !== 'input_text') return 'part-type'
      if (typeof part.text !== 'string') return 'part-text'
      if (Object.keys(part).some((key) => !['type', 'text'].includes(key))) return 'part-fields'
      if (message.role === 'user' && part.text.includes(PROMPT)) containsPrompt = true
    }
  }
  return containsPrompt ? undefined : 'marker'
}

function streamingResponse(response, fixture, responseId) {
  const itemId = `msg_${randomUUID().replaceAll('-', '')}`
  const message = {
    id: itemId,
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text: fixture.answer, annotations: [] }],
  }
  const result = {
    id: responseId,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: 'completed',
    model: fixture.model,
    output: [message],
    usage: {
      input_tokens: 9,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 4,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 13,
    },
  }
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'close',
  })
  const events = [
    { type: 'response.created', response: { ...result, status: 'in_progress', output: [] } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...message, status: 'in_progress', content: [] },
    },
    {
      type: 'response.content_part.added',
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    },
    {
      type: 'response.output_text.delta',
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      delta: fixture.answer,
    },
    {
      type: 'response.output_text.done',
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      text: fixture.answer,
    },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: result },
  ]
  for (const event of events)
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  response.end()
  return responseId
}

export async function prepareProductionModelTransport({
  port,
  completion: requestedCompletion,
  completionFixture,
  signal,
}) {
  const completion = structuredClone(requestedCompletion)
  if (completion !== undefined && completionFixture !== undefined)
    throw new TypeError('completion and completionFixture are mutually exclusive')
  if (
    completion !== undefined &&
    (!completion ||
      !['claude', 'codex', 'pi'].includes(completion.provider) ||
      (completion.hold !== undefined && typeof completion.hold !== 'boolean') ||
      !Array.isArray(completion.turns) ||
      completion.turns.length !==
        (completion.provider === 'claude' ||
        (completion.provider === 'pi' && completion.hold === true)
          ? 1
          : 2) ||
      [...completion.turns].some(
        (turn) =>
          !turn ||
          typeof turn.prompt !== 'string' ||
          typeof turn.reply !== 'string' ||
          !turn.prompt ||
          !turn.reply ||
          turn.prompt.length > MAX_COMPLETION_PROMPT_LENGTH ||
          turn.reply.length > 4096,
      ))
  )
    throw new Error('Invalid synthetic completion fixture')
  const fixture = completionFixture && { ...completionFixture }
  if (completionFixture !== undefined && !validFixture(fixture))
    throw new TypeError('invalid bounded synthetic completion fixture')
  const maxWireBytes = fixture ? MAX_WIRE_BYTES : RESUME_BODY_BYTES
  const resumeEnabled = completion !== undefined
  let completedCount = 0
  let reservedCount = 0
  let validationOutcome = 'pending'
  let admitted = 0
  let closing
  let requestLogOverflow = false
  const requests = []
  const sockets = new Set()
  const held = []
  function recordRequest(request) {
    const entry = {
      method: request.method,
      path: sanitizedRoute(request.url ?? ''),
      bytes: 0,
      completion: 'incomplete',
      admitted: false,
      responseId: null,
    }
    if (requests.length < 32) requests.push(entry)
    else requestLogOverflow = true
    return entry
  }
  class FixtureResponse extends ServerResponse {
    constructor(request, options) {
      super(request, options)
      this.entry = recordRequest(request)
    }
  }
  const server = createServer({ ServerResponse: FixtureResponse }, (request, response) => {
    const { entry } = response
    const chunks = []
    let receivedBytes = 0
    let oversized = false
    request.on('data', (chunk) => {
      receivedBytes += chunk.length
      entry.bytes = Math.min(maxWireBytes, receivedBytes)
      if (receivedBytes > maxWireBytes) {
        oversized = true
        entry.completion = 'oversized'
        if (completion !== undefined) validationOutcome = 'refused'
        request.destroy()
      } else if (fixture || resumeEnabled) chunks.push(chunk)
    })
    request.on('end', () => {
      if (closing || response.destroyed) return
      if (!oversized) entry.completion = 'complete'
      let body
      try {
        let bytes = Buffer.concat(chunks)
        const encoding = request.headers['content-encoding']
        if (encoding === 'gzip' && fixture)
          bytes = gunzipSync(bytes, { maxOutputLength: MAX_REQUEST_BYTES })
        else if (encoding === 'gzip') throw new Error('unsupported encoding')
        else if (encoding && encoding !== 'identity') throw new Error('unsupported encoding')
        if (bytes.length > (fixture ? MAX_REQUEST_BYTES : RESUME_BODY_BYTES))
          throw new Error('oversized')
        if (!isUtf8(bytes)) throw new Error('invalid UTF-8')
        body = JSON.parse(bytes.toString('utf8'))
      } catch {
        if (completion !== undefined) {
          entry.generation = 'refused'
          validationOutcome = 'refused'
          response.writeHead(400, { 'content-type': 'application/json', connection: 'close' })
          response.end('{"error":{"message":"Synthetic local fixture refused request"}}')
          return
        }
        if (fixture && request.method === 'POST' && request.url === '/v1/responses')
          entry.refusal = 'encoding'
        response.writeHead(503, { 'content-type': 'application/json', connection: 'close' })
        response.end('{"error":{"message":"No model generations are allowed in this scope"}}')
        return
      }
      let refusal = null
      if (!fixture && !resumeEnabled) refusal = 'fixture'
      else if (resumeEnabled) {
        const claude = completion.provider === 'claude'
        const messages = claude ? body?.messages : (body?.input ?? body?.messages)
        const nativeContext = (item) => {
          if (!item || !['system', 'developer', 'user'].includes(item.role)) return false
          const text = textOf(item.content)
          return (
            typeof text === 'string' &&
            !!text &&
            (item.role !== 'user' ||
              (typeof completion.cwd === 'string' &&
                (text.startsWith('# AGENTS.md instructions for ' + completion.cwd + '\n') ||
                  (text.startsWith('<environment_context>') &&
                    text.includes('<cwd>' + completion.cwd + '</cwd>')))))
          )
        }
        const claudeBetaRoute = request.url === '/v1/messages?beta=true'
        const claudeTrailingContext = (item) =>
          item?.role === 'system' &&
          (typeof item.content === 'string' ||
            (Array.isArray(item.content) &&
              item.content.every(
                (block) => block?.type === 'text' && typeof block.text === 'string',
              ))) &&
          textOf(item.content).length > 0
        const conversation = Array.isArray(messages)
          ? claude
            ? messages.at(-1)?.role === 'system' && claudeTrailingContext(messages.at(-1))
              ? messages.slice(0, -1)
              : messages
            : messages.filter((item) => !nativeContext(item))
          : null
        const expected = completion.turns[reservedCount]
        const roles = claude
          ? ['user']
          : reservedCount === 0
            ? ['user']
            : ['user', 'assistant', 'user']
        const expectedText = claude
          ? [expected?.prompt]
          : reservedCount === 0
            ? [expected?.prompt]
            : [completion.turns[0].prompt, completion.turns[0].reply, expected?.prompt]
        if (claude) {
          const diagnosticRole = (role) =>
            ['user', 'assistant', 'system'].includes(role) ? role : 'other'
          const blocks = (value) =>
            Array.isArray(value)
              ? value.slice(0, MAX_CLAUDE_CONTENT_BLOCK_SAMPLE).map((block) => ({
                  type: block?.type === 'text' ? 'text' : 'other',
                  textLength: typeof block?.text === 'string' ? block.text.length : null,
                }))
              : null
          const userItems = Array.isArray(messages)
            ? messages.filter((item) => item?.role === 'user').slice(0, 16)
            : []
          const userTexts = userItems.map((item) => textOf(item.content))
          const expectedPrompt = expected?.prompt
          const matchingUserText = userTexts.findIndex(
            (text) => typeof text === 'string' && text === expectedPrompt,
          )
          entry.claudeRequestShape = {
            stream: typeof body?.stream === 'boolean' ? body.stream : typeof body?.stream,
            modelType: body?.model === null ? 'null' : typeof body?.model,
            maxTokensType: body?.max_tokens === null ? 'null' : typeof body?.max_tokens,
            roles: Array.isArray(conversation)
              ? conversation.slice(0, 32).map((item) => diagnosticRole(item?.role))
              : null,
            messageCount: Array.isArray(conversation) ? conversation.length : null,
            userContent: userItems.map((item) => ({
              contentType: Array.isArray(item.content) ? 'array' : typeof item.content,
              textLength:
                typeof textOf(item.content) === 'string' ? textOf(item.content).length : null,
              blockCount: Array.isArray(item.content) ? item.content.length : null,
              blocks: blocks(item.content),
              exactExpectedPrompt: textOf(item.content) === expectedPrompt,
              containsExpectedPrompt:
                expectedPrompt !== undefined &&
                typeof textOf(item.content) === 'string' &&
                textOf(item.content).includes(expectedPrompt),
            })),
            systemType: body?.system === null ? 'null' : typeof body?.system,
            systemLength: typeof body?.system === 'string' ? body.system.length : null,
            systemBlockCount: Array.isArray(body?.system) ? body.system.length : null,
            systemBlocks: blocks(body?.system),
            expectedPromptUserIndex: matchingUserText < 0 ? null : matchingUserText,
            predicates: {
              method: request.method === 'POST',
              path: request.url === '/v1/messages' || claudeBetaRoute,
              betaRouteAlias: claudeBetaRoute,
              bodyObject: !!body && typeof body === 'object' && !Array.isArray(body),
              stream: body?.stream === true,
              model: typeof body?.model === 'string' && body.model.length > 0,
              maxTokens: Number.isSafeInteger(body?.max_tokens) && body.max_tokens > 0,
              messagesArray: Array.isArray(messages),
              messageCount: Array.isArray(conversation) && conversation.length === roles.length,
              roles:
                Array.isArray(conversation) &&
                conversation.length === roles.length &&
                conversation.every((item, index) => item?.role === roles[index]),
              contentShape:
                Array.isArray(conversation) &&
                conversation.every(
                  (item) =>
                    typeof item?.content === 'string' ||
                    (Array.isArray(item?.content) &&
                      item.content.every(
                        (block) => block && block.type === 'text' && typeof block.text === 'string',
                      )),
                ),
              exactPrompt:
                expectedPrompt !== undefined &&
                conversation?.length === 1 &&
                textOf(conversation[0]?.content) === expectedPrompt,
              systemShape:
                body?.system === undefined ||
                typeof body.system === 'string' ||
                (Array.isArray(body.system) &&
                  body.system.every(
                    (block) => block && block.type === 'text' && typeof block.text === 'string',
                  )),
            },
          }
        }
        const valid =
          request.method === 'POST' &&
          (completion.provider === 'claude'
            ? request.url === '/v1/messages' || claudeBetaRoute
            : request.url ===
              (completion.provider === 'codex' ? '/v1/responses' : '/v1/chat/completions')) &&
          body &&
          body.stream === true &&
          (!claude ||
            (typeof body.model === 'string' &&
              body.model.length > 0 &&
              Number.isSafeInteger(body.max_tokens) &&
              body.max_tokens > 0 &&
              (body.system === undefined ||
                typeof body.system === 'string' ||
                (Array.isArray(body.system) &&
                  body.system.every(
                    (block) => block && block.type === 'text' && typeof block.text === 'string',
                  ))))) &&
          reservedCount < completion.turns.length &&
          Array.isArray(conversation) &&
          conversation.length === roles.length &&
          conversation.every(
            (item, index) =>
              item &&
              item.role === roles[index] &&
              (!claude ||
                typeof item.content === 'string' ||
                (Array.isArray(item.content) &&
                  item.content.every(
                    (block) => block && block.type === 'text' && typeof block.text === 'string',
                  ))) &&
              (claude && completion.background === true && Array.isArray(item.content)
                ? item.content.at(-1)?.text === expectedText[index] &&
                  item.content
                    .slice(0, -1)
                    .every(
                      (block) =>
                        block.text.trim().startsWith('<system-reminder>') &&
                        block.text.trim().endsWith('</system-reminder>'),
                    )
                : textOf(item.content) === expectedText[index]),
          )
        if (!valid) {
          entry.generation = 'refused'
          validationOutcome = 'refused'
          response.writeHead(400, { 'content-type': 'application/json', connection: 'close' })
          response.end('{"error":{"message":"Synthetic local fixture refused request"}}')
          return
        }
        reservedCount++
        entry.admitted = true
        const generationIndex = reservedCount - 1
        const reply = completion.turns[generationIndex].reply
        const id = `local-${completedCount}`
        const itemId = `${id}-message`
        const events =
          completion.provider === 'claude'
            ? [
                [
                  'message_start',
                  {
                    type: 'message_start',
                    message: {
                      id,
                      type: 'message',
                      role: 'assistant',
                      content: [],
                      model: body.model,
                      stop_reason: null,
                      stop_sequence: null,
                      usage: { input_tokens: 1, output_tokens: 0 },
                    },
                  },
                ],
                [
                  'content_block_start',
                  {
                    type: 'content_block_start',
                    index: 0,
                    content_block: { type: 'text', text: '' },
                  },
                ],
                [
                  'content_block_delta',
                  {
                    type: 'content_block_delta',
                    index: 0,
                    delta: { type: 'text_delta', text: reply },
                  },
                ],
                ['content_block_stop', { type: 'content_block_stop', index: 0 }],
                [
                  'message_delta',
                  {
                    type: 'message_delta',
                    delta: { stop_reason: 'end_turn', stop_sequence: null },
                    usage: { output_tokens: 1 },
                  },
                ],
                ['message_stop', { type: 'message_stop' }],
              ].map(([type, value]) => `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`)
            : completion.provider === 'codex'
              ? [
                  { type: 'response.created', response: { id, status: 'in_progress' } },
                  {
                    type: 'response.output_item.added',
                    output_index: 0,
                    item: { id: itemId, type: 'message', role: 'assistant', content: [] },
                  },
                  {
                    type: 'response.content_part.added',
                    item_id: itemId,
                    output_index: 0,
                    content_index: 0,
                    part: { type: 'output_text', text: '' },
                  },
                  {
                    type: 'response.output_text.delta',
                    item_id: itemId,
                    output_index: 0,
                    content_index: 0,
                    delta: reply,
                  },
                  {
                    type: 'response.output_text.done',
                    item_id: itemId,
                    output_index: 0,
                    content_index: 0,
                    text: reply,
                  },
                  {
                    type: 'response.content_part.done',
                    item_id: itemId,
                    output_index: 0,
                    content_index: 0,
                    part: { type: 'output_text', text: reply },
                  },
                  {
                    type: 'response.output_item.done',
                    output_index: 0,
                    item: {
                      id: itemId,
                      type: 'message',
                      role: 'assistant',
                      content: [{ type: 'output_text', text: reply }],
                    },
                  },
                  {
                    type: 'response.completed',
                    response: {
                      id,
                      status: 'completed',
                      output: [
                        {
                          id: itemId,
                          type: 'message',
                          role: 'assistant',
                          content: [{ type: 'output_text', text: reply }],
                        },
                      ],
                    },
                  },
                ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
              : [
                  `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })}\n\n`,
                  `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] })}\n\n`,
                  `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
                  'data: [DONE]\n\n',
                ]
        const deliver = () => {
          completedCount++
          entry.generation = 'completed'
          validationOutcome = 'incomplete'
          response.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            connection: 'close',
          })
          response.end(events.join(''))
        }
        if (completion.hold === true) {
          entry.generation = 'pending'
          const pending = { response, entry, deliver, active: true }
          held.push(pending)
          response.once('close', () => {
            if (!pending.active) return
            pending.active = false
            entry.generation = 'cancelled'
            validationOutcome = 'incomplete'
            const index = held.indexOf(pending)
            if (index >= 0) held.splice(index, 1)
          })
        } else deliver()
        return
      } else if (request.method !== 'POST' || request.url !== '/v1/responses') refusal = 'path'
      else if (!body || typeof body !== 'object' || Array.isArray(body)) refusal = 'encoding'
      else if (body.model !== MODEL) refusal = 'model'
      else if (inputRefusal(body.input)) {
        refusal = 'input-shape'
        entry.inputRefusal = inputRefusal(body.input)
      } else if (body.stream !== true) {
        refusal = 'input-shape'
        entry.inputRefusal = 'stream'
      } else if (toolRefusal(body.tools)) {
        refusal = 'tools'
        entry.toolRefusal = toolRefusal(body.tools)
      } else if (admitted >= fixture.maxRequests) refusal = 'budget'
      if (refusal) {
        if (fixture && request.method === 'POST' && request.url === '/v1/responses')
          entry.refusal = refusal
        response.writeHead(503, { 'content-type': 'application/json', connection: 'close' })
        response.end('{"error":{"message":"No model generations are allowed in this scope"}}')
        return
      }
      admitted++
      entry.admitted = true
      entry.responseId = `resp_${randomUUID().replaceAll('-', '')}`
      if (!fixture.hold) streamingResponse(response, fixture, entry.responseId)
      else {
        const pending = { response, entry, active: true }
        held.push(pending)
        response.once('close', () => {
          if (!pending.active) return
          pending.active = false
          entry.completion = 'cancelled'
          const index = held.indexOf(pending)
          if (index >= 0) held.splice(index, 1)
        })
      }
    })
  })
  server.on('connect', (request, socket) => {
    recordRequest(request)
    socket.destroy()
  })
  server.on('checkExpectation', (_, response) => {
    response.writeHead(417, { connection: 'close' })
    response.end()
  })
  server.on('connection', (socket) => {
    socket.unref()
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  try {
    signal?.throwIfAborted()
    await new Promise((resolve, reject) =>
      server.listen(port, '127.0.0.1', resolve).once('error', reject),
    )
    signal?.throwIfAborted()
  } catch (error) {
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    throw error
  }
  server.unref()
  const actualPort = server.address().port
  return {
    endpoint: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    requests,
    get requestLogOverflow() {
      return requestLogOverflow
    },
    get completedCount() {
      return completedCount
    },
    get validationOutcome() {
      return completedCount === completion?.turns.length ? 'complete' : validationOutcome
    },
    get pendingCompletionCount() {
      return held.length
    },
    releaseNextCompletion() {
      if (closing || held.length === 0) return Promise.reject(new Error('No pending completion'))
      const pending = held.shift()
      if (pending.active === false || pending.response.destroyed)
        return Promise.reject(new Error('No pending completion'))
      pending.active = false
      if (pending.deliver) pending.deliver()
      else streamingResponse(pending.response, fixture, pending.entry.responseId)
      return Promise.resolve()
    },
    close() {
      if (closing) return closing
      closing = new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
      for (const pending of held.splice(0)) {
        pending.active = false
        pending.entry.generation = 'cancelled'
        if (resumeEnabled) validationOutcome = 'incomplete'
        pending.response.destroy()
      }
      for (const socket of sockets) socket.destroy()
      return closing
    },
  }
}

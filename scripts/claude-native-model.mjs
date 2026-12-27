import { createServer as createHttpServer } from 'node:http'

export const maximumModelRequests = 8
export const maximumModelRequestBytes = 2_000_000

function anthropicEvent(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

export function startModelServer({
  holdFirstResponse = false,
  scopedPrompt,
  onIdentity,
  responseScenario = 'default',
} = {}) {
  if (!['default', 'native-link-hint', 'bash-tool-use'].includes(responseScenario))
    throw new TypeError('Unknown response scenario')
  const requests = []
  const streams = []
  let firstResponseHeld = false
  let toolUseState = 'available'
  let requestBytes = 0
  let requestCount = 0
  let handlerError
  const server = createHttpServer(async (request, response) => {
    try {
      if (request.url === '/fixture/identity' && onIdentity) {
        let raw = ''
        for await (const chunk of request) {
          raw += chunk
          if (Buffer.byteLength(raw) > 65536) throw new Error('Identity payload bound exceeded')
        }
        await onIdentity(JSON.parse(raw))
        response.writeHead(204)
        response.end()
        return
      }
      requestCount += 1
      if (requestCount > maximumModelRequests) throw new Error('Model request count exceeded')
      const chunks = []
      for await (const chunk of request) {
        requestBytes += chunk.length
        if (requestBytes > maximumModelRequestBytes)
          throw new Error('Model request body bound exceeded')
        chunks.push(chunk)
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      if (request.url === '/probe') {
        requests.push({ method: request.method, url: request.url, status: 404 })
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end('{}')
        return
      }
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        requests.push({ method: request.method, url: request.url, malformed: true })
        response.writeHead(400)
        response.end()
        return
      }
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
      if (
        request.method !== 'POST' ||
        path !== '/v1/messages' ||
        typeof body?.model !== 'string' ||
        !body.model ||
        !Array.isArray(body.messages) ||
        !body.messages.length ||
        !body.messages.every(
          (message) =>
            message &&
            ['user', 'assistant', 'system'].includes(message.role) &&
            (typeof message.content === 'string' || Array.isArray(message.content)),
        )
      ) {
        requests.push({ method: request.method, url: request.url, body })
        response.writeHead(404)
        response.end()
        return
      }
      requests.push({ method: request.method, url: request.url, body })
      const lastMessage = body.messages.at(-1)
      const lastText =
        typeof lastMessage?.content === 'string'
          ? lastMessage.content
          : lastMessage?.content?.at(-1)?.type === 'text'
            ? lastMessage.content.at(-1).text
            : undefined
      const scrollFixture =
        lastMessage?.role === 'user' && lastText === 'f show synthetic scroll fixture'
      const matchingToolResult =
        responseScenario === 'bash-tool-use' &&
        toolUseState === 'pending' &&
        lastMessage?.role === 'user' &&
        Array.isArray(lastMessage.content) &&
        lastMessage.content.some(
          (block) =>
            block?.type === 'tool_result' &&
            block.tool_use_id === 'fixture_bash_1' &&
            (typeof block.content === 'string' ||
              (Array.isArray(block.content) &&
                block.content.length > 0 &&
                block.content.every(
                  (content) =>
                    content &&
                    typeof content === 'object' &&
                    ((content.type === 'text' && typeof content.text === 'string') ||
                      (content.type === 'image' &&
                        content.source &&
                        typeof content.source === 'object')),
                ))),
        )
      const current = body.messages.findLast((message) => message.role !== 'system')
      const block = Array.isArray(current?.content) ? current.content.at(-1) : undefined
      const scoped =
        scopedPrompt &&
        current?.role === 'user' &&
        (current.content === scopedPrompt ||
          (block?.type === 'text' && block.text === scopedPrompt))
      const hold = holdFirstResponse && !firstResponseHeld && (!scopedPrompt || scoped)
      const stream = { started: false, closed: false, completed: false }
      if (scopedPrompt) stream.scoped = scoped
      streams.push(stream)
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      anthropicEvent(response, 'message_start', {
        type: 'message_start',
        message: {
          id: 'msg_fixture',
          type: 'message',
          role: 'assistant',
          content: [],
          model: 'fixture',
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      })
      const sendsToolUse =
        responseScenario === 'bash-tool-use' &&
        (toolUseState === 'available' || (toolUseState === 'pending' && !matchingToolResult))
      if (sendsToolUse) {
        toolUseState = 'pending'
        anthropicEvent(response, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'tool_use',
            id: 'fixture_bash_1',
            name: 'Bash',
            input: {},
          },
        })
        anthropicEvent(response, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: {
            type: 'input_json_delta',
            partial_json: JSON.stringify({ command: 'printf holi-fixture' }),
          },
        })
        anthropicEvent(response, 'content_block_stop', { type: 'content_block_stop', index: 0 })
      } else {
        if (matchingToolResult) toolUseState = 'completed'
        anthropicEvent(response, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        anthropicEvent(response, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: {
            type: 'text_delta',
            text: matchingToolResult
              ? 'Fixture tool completed.'
              : hold
                ? 'Synthetic response underway.'
                : scrollFixture
                  ? Array.from(
                      { length: 160 },
                      (_, index) => 'HOLI_SCROLL_ROW_' + String(index + 1).padStart(3, '0'),
                    ).join('\n') +
                    '\nhttp://example.invalid/holi-1169-recovery\nhttps://example.invalid/holi-1169-recovery'
                  : responseScenario === 'native-link-hint'
                    ? 'Fixture response. https://example.invalid/holi-1169-recovery http://example.invalid/holi-1169-recovery\nQuoted inert text: “Permission denied; approval required.” The fixture-command-name is plain prose, not a control.'
                    : 'Fixture response.',
          },
        })
        anthropicEvent(response, 'content_block_stop', { type: 'content_block_stop', index: 0 })
      }
      stream.started = true
      response.once('close', () => {
        if (!stream.completed) stream.closed = true
      })
      if (hold) {
        firstResponseHeld = true
        await new Promise((resolve) => {
          response.once('close', resolve)
        })
      }
      if (response.destroyed) return
      anthropicEvent(response, 'message_delta', {
        type: 'message_delta',
        delta: {
          stop_reason: sendsToolUse ? 'tool_use' : 'end_turn',
          stop_sequence: null,
        },
        usage: { output_tokens: 3 },
      })
      anthropicEvent(response, 'message_stop', { type: 'message_stop' })
      response.end()
      stream.completed = true
    } catch (error) {
      handlerError ??= error
      if (!response.headersSent) response.writeHead(500)
      response.end()
    }
  })
  server.requestTimeout = 5_000
  server.headersTimeout = 5_000
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () =>
      resolve({
        server,
        port: server.address().port,
        requests,
        streams,
        get requestCount() {
          return requestCount
        },
        get handlerError() {
          return handlerError
        },
      }),
    )
  })
}

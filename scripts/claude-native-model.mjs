import { createServer as createHttpServer } from 'node:http'

function anthropicEvent(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

export function startModelServer({ holdFirstResponse = false } = {}) {
  const requests = []
  const streams = []
  let firstResponseHeld = false
  let releaseHeldResponse
  let requestBytes = 0
  let requestCount = 0
  let handlerError
  const server = createHttpServer(async (request, response) => {
    try {
      requestCount += 1
      if (requestCount > 8) throw new Error('Model request count exceeded')
      const chunks = []
      for await (const chunk of request) {
        requestBytes += chunk.length
        if (requestBytes > 2_000_000) throw new Error('Model request body bound exceeded')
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
      if (request.method !== 'POST' || request.url !== '/v1/messages' || !body?.model) {
        requests.push({ method: request.method, url: request.url, body })
        response.writeHead(404)
        response.end()
        return
      }
      requests.push({ method: request.method, url: request.url, body })
      const stream = { started: true, closed: false, completed: false }
      streams.push(stream)
      if (holdFirstResponse && !firstResponseHeld) {
        firstResponseHeld = true
        await new Promise((resolve) => {
          releaseHeldResponse = resolve
          response.once('close', () => {
            stream.closed = true
            resolve()
          })
        })
      }
      if (response.destroyed) {
        stream.closed = true
        return
      }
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
      anthropicEvent(response, 'content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      })
      anthropicEvent(response, 'content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Fixture response.' },
      })
      anthropicEvent(response, 'content_block_stop', { type: 'content_block_stop', index: 0 })
      anthropicEvent(response, 'message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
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
        releaseHeldResponse: () => releaseHeldResponse?.(),
        get handlerError() {
          return handlerError
        },
      }),
    )
  })
}

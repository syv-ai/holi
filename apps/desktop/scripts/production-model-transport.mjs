import { createServer } from 'node:http'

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

export async function prepareProductionModelTransport({ port, generationMode = 'deny' }) {
  if (!['deny', 'synthetic-completion'].includes(generationMode))
    throw new Error('Unsupported production model generation mode')
  const requests = []
  let requestLogOverflow = false
  const sockets = new Set()
  const server = createServer((request, response) => {
    const entry = {
      method: request.method,
      path: sanitizedRoute(request.url ?? ''),
      bytes: 0,
      completion: 'incomplete',
    }
    if (requests.length < 32) requests.push(entry)
    else requestLogOverflow = true
    request.on('data', (chunk) => {
      const bytes = entry.bytes + chunk.length
      entry.bytes = Math.min(bytes, 65536)
      if (bytes > 65536) {
        entry.completion = 'oversized'
        request.destroy()
      }
    })
    request.on('end', () => {
      if (entry.completion === 'oversized') return
      entry.completion = 'complete'
      if (generationMode !== 'synthetic-completion') {
        response.writeHead(503, { 'content-type': 'application/json', connection: 'close' })
        response.end('{"error":{"message":"No model generations are allowed in this scope"}}')
        return
      }
      if (entry.path === '/v1/responses' || entry.path === '/responses') {
        response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
        response.end(
          [
            'event: response.created\\ndata: {"type":"response.created","response":{"id":"resp-local","status":"in_progress"}}\\n\\n',
            'event: response.output_text.delta\\ndata: {"type":"response.output_text.delta","delta":"Synthetic local completion."}\\n\\n',
            'event: response.completed\\ndata: {"type":"response.completed","response":{"id":"resp-local","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Synthetic local completion."}]}]}}\\n\\n',
            'data: [DONE]\\n\\n',
          ].join(''),
        )
        return
      }
      if (entry.path === '/v1/chat/completions' || entry.path === '/chat/completions') {
        response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
        response.end(
          [
            'data: {"id":"chat-local","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\\n\\n',
            'data: {"id":"chat-local","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Synthetic local completion."},"finish_reason":null}]}\\n\\n',
            'data: {"id":"chat-local","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\\n\\n',
            'data: [DONE]\\n\\n',
          ].join(''),
        )
        return
      }
      response.writeHead(503, { 'content-type': 'application/json', connection: 'close' })
      response.end('{"error":{"message":"No model generations are allowed in this scope"}}')
    })
  })
  server.on('connection', (socket) => {
    socket.unref()
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise((resolve, reject) =>
    server.listen(port, '127.0.0.1', resolve).once('error', reject),
  )
  server.unref()
  const actualPort = server.address().port
  return {
    endpoint: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    requests,
    get requestLogOverflow() {
      return requestLogOverflow
    },
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        for (const socket of sockets) socket.destroy()
      })
    },
  }
}

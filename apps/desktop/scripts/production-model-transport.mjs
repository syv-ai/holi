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

export async function prepareProductionModelTransport({ port, completionFixture }) {
  if (completionFixture) {
    const responseText = JSON.stringify(completionFixture.response)
    if (
      completionFixture.model !== 'gpt-5.1-codex-mini' ||
      typeof completionFixture.input !== 'string' ||
      Buffer.byteLength(completionFixture.input) > 2048 ||
      !Number.isInteger(completionFixture.remaining) ||
      completionFixture.remaining < 1 ||
      completionFixture.remaining > 2 ||
      Buffer.byteLength(responseText) > 8192
    )
      throw new TypeError('invalid bounded synthetic completion fixture')
  }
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
    const chunks = []
    request.on('data', (chunk) => {
      const bytes = entry.bytes + chunk.length
      entry.bytes = Math.min(bytes, 65536)
      if (bytes > 65536) {
        entry.completion = 'oversized'
        request.destroy()
      } else if (completionFixture) chunks.push(chunk)
    })
    request.on('end', () => {
      if (entry.completion !== 'oversized') entry.completion = 'complete'
      let allowed = false
      if (
        completionFixture &&
        request.method === 'POST' &&
        sanitizedRoute(request.url ?? '') === '/v1/responses'
      ) {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          allowed =
            body.model === completionFixture.model &&
            body.input === completionFixture.input &&
            completionFixture.remaining > 0
        } catch {}
      }
      if (allowed) {
        completionFixture.remaining -= 1
        response.writeHead(200, { 'content-type': 'application/json', connection: 'close' })
        response.end(JSON.stringify(completionFixture.response))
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

import { createServer } from 'node:http'

const bodyLimit = 65536

export async function prepareProductionModelTransport({ port, completion }) {
  if (completion !== undefined) {
    if (
      !completion ||
      !['codex', 'pi'].includes(completion.provider) ||
      !Array.isArray(completion.turns) ||
      completion.turns.length !== 2 ||
      completion.turns.some(
        (turn) =>
          !turn ||
          typeof turn.prompt !== 'string' ||
          typeof turn.reply !== 'string' ||
          !turn.prompt ||
          !turn.reply ||
          turn.prompt.length > 4096 ||
          turn.reply.length > 4096,
      )
    )
      throw new Error('Invalid synthetic completion fixture')
  }
  const requests = []
  let requestLogOverflow = false
  let completedCount = 0
  let validationOutcome = 'pending'
  const sockets = new Set()
  const endpointPath = completion?.provider === 'codex' ? '/v1/responses' : '/v1/chat/completions'
  const server = createServer((request, response) => {
    const entry = {
      method: request.method,
      path: request.url?.split(/[?#]/, 1)[0] ?? '<other>',
      bytes: 0,
      completion: 'incomplete',
    }
    if (requests.length < 32) requests.push(entry)
    else requestLogOverflow = true
    const chunks = []
    let total = 0
    request.on('data', (chunk) => {
      total += chunk.length
      entry.bytes = Math.min(total, bodyLimit)
      if (total > bodyLimit) {
        entry.completion = 'oversized'
        entry.bytes = bodyLimit
        validationOutcome = 'refused'
        request.destroy()
      } else chunks.push(chunk)
    })
    request.on('end', () => {
      if (entry.completion === 'oversized') return
      entry.completion = 'complete'
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        body = null
      }
      const messages = body?.input ?? body?.messages
      const valid =
        completion &&
        request.method === 'POST' &&
        request.url === endpointPath &&
        body &&
        body.stream === true &&
        completedCount < 2 &&
        Array.isArray(messages) &&
        messages.some((item) => item.content === completion.turns[completedCount].prompt) &&
        (completedCount === 0 ||
          (messages.some((item) => item.content === completion.turns[0].prompt) &&
            messages.some((item) => item.content === completion.turns[0].reply)))
      if (!valid) {
        validationOutcome = 'refused'
        response.writeHead(completion ? 400 : 503, {
          'content-type': 'application/json',
          connection: 'close',
        })
        response.end('{"error":{"message":"Synthetic local fixture refused request"}}')
        return
      }
      completedCount++
      validationOutcome = completedCount === 2 ? 'complete' : 'incomplete'
      const reply = completion.turns[completedCount - 1].reply
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        connection: 'close',
      })
      const frames =
        completion.provider === 'codex'
          ? [
              `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: `local-${completedCount}`, status: 'in_progress' } })}\n\n`,
              `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: reply })}\n\n`,
              `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: `local-${completedCount}`, status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: reply }] }] } })}\n\n`,
              'data: [DONE]\n\n',
            ]
          : [
              `data: ${JSON.stringify({ id: `local-${completedCount}`, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })}\n\n`,
              `data: ${JSON.stringify({ id: `local-${completedCount}`, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] })}\n\n`,
              `data: ${JSON.stringify({ id: `local-${completedCount}`, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
              'data: [DONE]\n\n',
            ]
      response.end(frames.join(''))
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
    get completedCount() {
      return completedCount
    },
    get validationOutcome() {
      return validationOutcome
    },
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        for (const socket of sockets) socket.destroy()
      })
    },
  }
}

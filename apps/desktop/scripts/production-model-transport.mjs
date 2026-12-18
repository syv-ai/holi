import { createServer } from 'node:http'

const bodyLimit = 65536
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
const safeRoute = (target) => {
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

export async function prepareProductionModelTransport({ port, completion }) {
  if (completion !== undefined) {
    if (
      !completion ||
      !['claude', 'codex', 'pi'].includes(completion.provider) ||
      !Array.isArray(completion.turns) ||
      completion.turns.length !== (completion.provider === 'claude' ? 1 : 2) ||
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
  const endpointPath =
    completion?.provider === 'codex'
      ? '/v1/responses'
      : completion?.provider === 'claude'
        ? '/v1/messages'
        : '/v1/chat/completions'
  const server = createServer((request, response) => {
    const entry = {
      method: request.method,
      path: safeRoute(request.url),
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
      const claude = completion?.provider === 'claude'
      const messages = claude ? body?.messages : (body?.input ?? body?.messages)
      const nativeContext = (item) => {
        if (!item || !['system', 'developer', 'user'].includes(item.role)) return false
        const text = textOf(item.content)
        if (typeof text !== 'string' || !text) return false
        if (item.role !== 'user') return true
        return (
          typeof completion?.cwd === 'string' &&
          (text.startsWith('# AGENTS.md instructions for ' + completion.cwd + '\n') ||
            (text.startsWith('<environment_context>') &&
              text.includes('<cwd>' + completion.cwd + '</cwd>')))
        )
      }
      const conversation = Array.isArray(messages)
        ? claude
          ? messages
          : messages.filter((item) => !nativeContext(item))
        : null
      const expected = completion?.turns?.[completedCount]
      const roles =
        completion?.provider === 'claude'
          ? ['user']
          : completedCount === 0
            ? ['user']
            : ['user', 'assistant', 'user']
      const expectedText =
        completion?.provider === 'claude'
          ? [expected?.prompt]
          : completedCount === 0
            ? [expected?.prompt]
            : [completion?.turns?.[0]?.prompt, completion?.turns?.[0]?.reply, expected?.prompt]
      const valid = Boolean(
        completion &&
        request.method === 'POST' &&
        request.url === endpointPath &&
        body &&
        body.stream === true &&
        (completion.provider !== 'claude' ||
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
        completedCount < completion.turns.length &&
        Array.isArray(conversation) &&
        conversation.length === roles.length &&
        conversation.every(
          (item, index) =>
            item &&
            item.role === roles[index] &&
            (!claude || typeof item.content === 'string' || Array.isArray(item.content)) &&
            (!claude ||
              typeof item.content === 'string' ||
              item.content.every(
                (block) => block && block.type === 'text' && typeof block.text === 'string',
              )) &&
            textOf(item.content) === expectedText[index],
        ),
      )
      if (!valid) {
        if (completion) entry.generation = 'refused'
        validationOutcome =
          completedCount === (completion?.turns.length ?? 2) ? 'complete' : 'refused'
        response.writeHead(completion ? 400 : 503, {
          'content-type': 'application/json',
          connection: 'close',
        })
        response.end('{"error":{"message":"Synthetic local fixture refused request"}}')
        return
      }
      completedCount++
      entry.generation = 'completed'
      validationOutcome = completedCount === completion.turns.length ? 'complete' : 'incomplete'
      const reply = completion.turns[completedCount - 1].reply
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        connection: 'close',
      })
      const id = `local-${completedCount}`
      const itemId = `${id}-message`
      const frames =
        completion.provider === 'claude'
          ? [
              `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id, type: 'message', role: 'assistant', content: [], model: 'claude-fixture', stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } })}\n\n`,
              `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
              `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } })}\n\n`,
              `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
              `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })}\n\n`,
              `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
            ]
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

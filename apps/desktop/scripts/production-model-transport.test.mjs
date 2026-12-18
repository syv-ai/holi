import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import { prepareProductionModelTransport } from './production-model-transport.mjs'

function send(port, { path = '/v1/responses?secret=query', method = 'POST', body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { 'content-length': Buffer.byteLength(body) },
      },
      (res) => {
        let text = ''
        res
          .setEncoding('utf8')
          .on('data', (chunk) => (text += chunk))
          .on('end', () => resolve({ status: res.statusCode, text }))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

test('records bounded, sanitized attempts and refuses generations', async () => {
  const transport = await prepareProductionModelTransport({ port: 0 })
  try {
    const response = await send(transport.port, { body: '{"secret":"never-log"}' })
    assert.equal(response.status, 503)
    const claude = await send(transport.port, { path: '/v1/messages', body: '{"model":"fixture"}' })
    assert.equal(claude.status, 503)
    assert.equal(transport.requests[1].path, '/v1/messages')
    await send(transport.port, {
      path: '/private/path?token=hidden',
      body: 'x'.repeat(65537),
    }).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(transport.requests[0].path, '/v1/responses')
    assert.equal(transport.requests[0].completion, 'complete')
    assert.equal(transport.requests[2].path, '<other>')
    assert.equal(transport.requests[2].completion, 'oversized')
    assert.equal(JSON.stringify(transport.requests).includes('secret'), false)
    assert.equal(JSON.stringify(transport.requests).includes('hidden'), false)
    assert.equal(JSON.stringify(transport.requests).includes('never-log'), false)
    for (let i = 0; i < 32; i++) await send(transport.port, { path: '/v1/models' })
    assert.equal(transport.requests.length, 32)
    assert.equal(transport.requestLogOverflow, true)
  } finally {
    await transport.close()
  }
})

test('synthetic completion mode streams local Codex and Pi replies while deny remains default', async () => {
  const denied = await prepareProductionModelTransport({ port: 0 })
  const synthetic = await prepareProductionModelTransport({
    port: 0,
    generationMode: 'synthetic-completion',
  })
  try {
    const refusal = await send(denied.port, { body: '{}', path: '/v1/responses' })
    assert.equal(refusal.status, 503)
    const responses = await send(synthetic.port, { body: '{}', path: '/v1/responses' })
    assert.equal(responses.status, 200)
    assert.match(responses.text, /response\.output_text\.delta/u)
    assert.match(responses.text, /Synthetic local completion\./u)
    const chat = await send(synthetic.port, { body: '{}', path: '/v1/chat/completions' })
    assert.equal(chat.status, 200)
    assert.match(chat.text, /chat\.completion\.chunk/u)
    assert.match(chat.text, /Synthetic local completion\./u)
    assert.equal(synthetic.requests.length, 2)
    assert(synthetic.requests.every((entry) => entry.completion === 'complete'))
  } finally {
    await denied.close()
    await synthetic.close()
  }
})

test('records incomplete headers and close drains an open request', async () => {
  const transport = await prepareProductionModelTransport({ port: 0 })
  const socket = await import('node:net').then(({ createConnection }) =>
    createConnection(transport.port, '127.0.0.1'),
  )
  await once(socket, 'connect')
  socket.write(
    'POST /v1/chat/completions HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\npartial',
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(transport.requests[0].completion, 'incomplete')
  await transport.close()
  socket.destroy()
})

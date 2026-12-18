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

test('opts into only a bounded exact synthetic Responses fixture', async () => {
  const fixture = {
    model: 'gpt-5.1-codex-mini',
    input: 'Holi synthetic job fixture',
    remaining: 1,
    response: {
      id: 'resp_fixture',
      object: 'response',
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'fixture completion' }],
        },
      ],
    },
  }
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture })
  try {
    const allowed = await send(transport.port, {
      body: JSON.stringify({ model: fixture.model, input: fixture.input }),
    })
    assert.equal(allowed.status, 200)
    assert.equal(JSON.parse(allowed.text).output[0].content[0].text, 'fixture completion')
    const repeated = await send(transport.port, {
      body: JSON.stringify({ model: fixture.model, input: fixture.input }),
    })
    assert.equal(repeated.status, 503)
    const other = await send(transport.port, {
      body: JSON.stringify({ model: fixture.model, input: 'different request' }),
    })
    assert.equal(other.status, 503)
    assert.equal(JSON.stringify(transport.requests).includes(fixture.input), false)
  } finally {
    await transport.close()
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

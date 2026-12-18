import assert from 'node:assert/strict'
import { request } from 'node:http'
import test from 'node:test'
import { prepareProductionModelTransport } from './production-model-transport.mjs'

function send(port, { path = '/v1/responses', method = 'POST', body = {} } = {}) {
  const text = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { 'content-length': Buffer.byteLength(text) },
      },
      (res) => {
        let data = ''
        res
          .setEncoding('utf8')
          .on('data', (chunk) => (data += chunk))
          .on('end', () => resolve({ status: res.statusCode, text: data }))
      },
    )
    req.on('error', reject).end(text)
  })
}

function frames(text) {
  return text
    .trim()
    .split('\n\n')
    .map((frame) =>
      frame.split('\n').reduce((result, line) => {
        const index = line.indexOf(': ')
        if (index >= 0) result[line.slice(0, index)] = line.slice(index + 2)
        return result
      }, {}),
    )
}

test('deny remains default and completion is scoped to two validated Codex turns', async () => {
  const denied = await prepareProductionModelTransport({ port: 0 })
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: {
      provider: 'codex',
      turns: [
        { prompt: 'first prompt', reply: 'first answer' },
        { prompt: 'second prompt', reply: 'second answer' },
      ],
    },
  })
  const body = (input) => ({ stream: true, input })
  try {
    assert.equal((await send(denied.port)).status, 503)
    assert.equal((await send(transport.port, { body: {} })).status, 400)
    const first = await send(transport.port, {
      body: body([{ role: 'user', content: 'first prompt' }]),
    })
    assert.equal(first.status, 200)
    const parsed = frames(first.text)
      .filter((frame) => frame.data && frame.data !== '[DONE]')
      .map((frame) => JSON.parse(frame.data))
    assert(
      parsed.some(
        (frame) =>
          frame.type === 'response.completed' &&
          frame.response.output[0].content[0].text === 'first answer',
      ),
    )
    assert.equal(
      (await send(transport.port, { body: body([{ role: 'user', content: 'second prompt' }]) }))
        .status,
      400,
    )
    const second = await send(transport.port, {
      body: body([
        { role: 'user', content: 'first prompt' },
        { role: 'assistant', content: 'first answer' },
        { role: 'user', content: 'second prompt' },
      ]),
    })
    assert.equal(second.status, 200)
    assert.equal(transport.completedCount, 2)
    assert.equal(transport.validationOutcome, 'complete')
    assert.equal(
      (await send(transport.port, { body: body([{ role: 'user', content: 'second prompt' }]) }))
        .status,
      400,
    )
  } finally {
    await denied.close()
    await transport.close()
  }
})

test('Pi responses are real parseable SSE and wrong endpoint refuses', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: {
      provider: 'pi',
      turns: [
        { prompt: 'one', reply: 'answer one' },
        { prompt: 'two', reply: 'answer two' },
      ],
    },
  })
  try {
    const response = await send(transport.port, {
      path: '/v1/responses',
      body: { stream: true, messages: [{ role: 'user', content: 'one' }] },
    })
    assert.equal(response.status, 400)
    const reply = await send(transport.port, {
      path: '/v1/chat/completions',
      body: { stream: true, messages: [{ role: 'user', content: 'one' }] },
    })
    assert.equal(reply.status, 200)
    const parsed = frames(reply.text)
      .filter((frame) => frame.data && frame.data !== '[DONE]')
      .map((frame) => JSON.parse(frame.data))
    assert(parsed.some((frame) => frame.choices[0].delta.content === 'answer one'))
  } finally {
    await transport.close()
  }
})

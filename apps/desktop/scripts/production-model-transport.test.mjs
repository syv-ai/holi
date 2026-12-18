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
      cwd: '/synthetic/vault',
      turns: [
        { prompt: 'first prompt', reply: 'first answer' },
        { prompt: 'second prompt', reply: 'second answer' },
      ],
    },
  })
  const body = (input) => ({ stream: true, input })
  try {
    assert.equal((await send(denied.port)).status, 503)
    assert.equal(
      (await send(denied.port, { path: '/private-credential/v1/responses/secret?token=hidden' }))
        .status,
      503,
    )
    assert.deepEqual(
      denied.requests.map((entry) => entry.path),
      ['/v1/responses', '/v1/responses'],
    )
    assert.equal((await send(transport.port, { body: body([null]) })).status, 400)
    assert.equal(
      (await send(transport.port, { body: body([{ role: 'assistant', content: 'first prompt' }]) }))
        .status,
      400,
    )
    assert.equal((await send(transport.port, { body: {} })).status, 400)
    assert.equal(
      (
        await send(transport.port, {
          path: '/private/v1/responses/credential',
          body: body([{ role: 'user', content: 'first prompt' }]),
        })
      ).status,
      400,
    )
    assert.equal(transport.completedCount, 0)
    const first = await send(transport.port, {
      body: body([
        {
          role: 'developer',
          content: [{ type: 'input_text', text: 'Native read-only instructions' }],
        },
        {
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: '# AGENTS.md instructions for /synthetic/vault\nSynthetic instructions',
            },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: '<environment_context>\n<cwd>/synthetic/vault</cwd>\n</environment_context>',
            },
          ],
        },
        { role: 'user', content: [{ type: 'input_text', text: 'first prompt' }] },
      ]),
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
        { role: 'assistant', content: [{ type: 'output_text', text: 'first answer' }] },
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
    assert.equal(transport.completedCount, 2)
    assert.equal(transport.validationOutcome, 'complete')
    assert.equal(transport.requests.filter((entry) => entry.generation === 'completed').length, 2)
    assert(transport.requests.some((entry) => entry.generation === 'refused'))
  } finally {
    await denied.close()
    await transport.close()
  }
})

test('Claude completion is one strictly scoped local Messages turn', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: {
      provider: 'claude',
      cwd: '/synthetic/vault',
      turns: [{ prompt: 'local background prompt', reply: 'local background answer' }],
    },
  })
  try {
    const requestBody = {
      model: 'claude-fixture',
      max_tokens: 32,
      stream: true,
      messages: [{ role: 'user', content: 'local background prompt' }],
    }
    const withExtraMessage = await send(transport.port, {
      path: '/v1/messages',
      body: {
        ...requestBody,
        messages: [
          {
            role: 'user',
            content: '<environment_context>\n<cwd>/synthetic/vault</cwd>\n</environment_context>',
          },
          ...requestBody.messages,
        ],
      },
    })
    assert.equal(withExtraMessage.status, 400)
    assert.equal(transport.completedCount, 0)
    assert.equal(
      (
        await send(transport.port, {
          path: '/v1/messages',
          body: { ...requestBody, messages: [{ role: 'user', content: 'different prompt' }] },
        })
      ).status,
      400,
    )
    assert.equal(
      (
        await send(transport.port, {
          path: '/v1/messages',
          body: { ...requestBody, system: { text: 'not valid system metadata' } },
        })
      ).status,
      400,
    )
    assert.equal(transport.completedCount, 0)
    const reply = await send(transport.port, { path: '/v1/messages', body: requestBody })
    assert.equal(reply.status, 200)
    assert.equal(transport.completedCount, 1)
    assert.equal(transport.validationOutcome, 'complete')
    const parsed = frames(reply.text).map((frame) => ({
      event: frame.event,
      data: JSON.parse(frame.data),
    }))
    assert(parsed.every(({ event, data }) => event === data.type))
    assert.deepEqual(
      parsed
        .filter(({ data }) => data.type === 'content_block_delta')
        .map(({ data }) => data.delta.text),
      ['local background answer'],
    )
    assert.equal(
      parsed.find(({ data }) => data.type === 'message_delta').data.delta.stop_reason,
      'end_turn',
    )
    assert.equal(
      parsed.filter(({ data }) => data.type === 'content_block_start')[0].data.content_block.type,
      'text',
    )
    assert.equal(
      (await send(transport.port, { path: '/v1/messages', body: requestBody })).status,
      400,
    )
  } finally {
    await transport.close()
  }
})

test('Claude accepts native text blocks and top-level system context without extra turns', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: {
      provider: 'claude',
      turns: [{ prompt: 'native prompt', reply: 'native answer' }],
    },
  })
  try {
    const reply = await send(transport.port, {
      path: '/v1/messages',
      body: {
        model: 'claude-fixture',
        max_tokens: 32,
        stream: true,
        system: [
          { type: 'text', text: 'Native system context', cache_control: { type: 'ephemeral' } },
        ],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'native prompt' }] }],
      },
    })
    assert.equal(reply.status, 200)
    const events = frames(reply.text).map((frame) => JSON.parse(frame.data))
    assert.equal(
      events.find((event) => event.type === 'content_block_delta').delta.text,
      'native answer',
    )
    assert.equal(events.at(-1).type, 'message_stop')
  } finally {
    await transport.close()
  }
})

test('Claude refuses invalid and oversized traffic without consuming the turn or retaining raw input', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: { provider: 'claude', turns: [{ prompt: 'allowed', reply: 'answer' }] },
  })
  const body = {
    model: 'claude-fixture',
    max_tokens: 32,
    stream: true,
    messages: [{ role: 'user', content: 'allowed' }],
  }
  try {
    for (const options of [
      { method: 'PUT', path: '/v1/messages', body },
      { path: '/v1/chat/completions', body },
      { path: '/v1/messages', body: { ...body, stream: false } },
      { path: '/v1/messages', body: { ...body, model: null } },
      { path: '/v1/messages', body: { ...body, max_tokens: 0 } },
      { path: '/v1/messages', body: { ...body, messages: 'allowed' } },
      {
        path: '/v1/messages',
        body: {
          ...body,
          messages: [{ role: 'user', content: [{ type: 'tool_result', text: 'allowed' }] }],
        },
      },
      { path: '/v1/messages', body: { ...body, system: [{ type: 'image', text: 'unexpected' }] } },
    ])
      assert.equal((await send(transport.port, options)).status, 400)
    const oversized = await send(transport.port, {
      path: '/v1/messages',
      body: { ...body, system: 'x'.repeat(100_000) },
    }).catch(() => null)
    assert.notEqual(oversized?.status, 200)
    const traffic = 40
    for (let index = 0; index < traffic; index++) {
      assert.equal(
        (
          await send(transport.port, {
            path: '/private-secret-marker/v1/messages?token=private-secret-marker',
            body,
          })
        ).status,
        400,
      )
    }
    assert(transport.requestLogOverflow)
    assert(transport.requests.length < traffic)
    assert(!JSON.stringify(transport.requests).includes('private-secret-marker'))
    assert.equal((await send(transport.port, { path: '/v1/messages', body })).status, 200)
  } finally {
    await transport.close()
  }
  await assert.rejects(send(transport.port, { path: '/v1/messages', body }))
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

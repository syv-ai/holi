import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { request } from 'node:http'
import test from 'node:test'
import { hasProductionClaudeTurnReceipt } from './production-claude-turn-receipt.mjs'
import { prepareProductionModelTransport } from './production-model-transport.mjs'

const fixture = () => ({
  model: 'gpt-5.1-codex-mini',
  prompt: 'Holi synthetic job notification fixture',
  answer: 'Synthetic local job completed.',
  maxRequests: 2,
  hold: false,
})
const body = (overrides = {}) => ({
  model: 'gpt-5.1-codex-mini',
  stream: true,
  input: [
    { role: 'developer', content: [{ type: 'input_text', text: 'Follow instructions.' }] },
    {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'Holi synthetic job notification fixture' }],
    },
  ],
  tools: [],
  ...overrides,
})

function send(port, { path = '/v1/responses', value = body(), encoded = false } = {}) {
  const bytes = Buffer.from(
    typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
  )
  const payload = encoded ? gzipSync(bytes) : bytes
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: encoded ? { 'content-encoding': 'gzip' } : {},
    body: payload,
  }).then(async (response) => ({ status: response.status, text: await response.text() }))
}

test('a cancelled listener releases its port before rejection and a retry owns it', async () => {
  const initial = await prepareProductionModelTransport({ port: 0 })
  const { port } = initial
  await initial.close()
  const controller = new AbortController()
  const pending = prepareProductionModelTransport({ port, signal: controller.signal })
  queueMicrotask(() => controller.abort())
  await assert.rejects(pending, { name: 'AbortError' })

  const retry = new AbortController()
  const transport = await prepareProductionModelTransport({ port, signal: retry.signal })
  try {
    retry.abort()
    assert.equal((await send(port)).status, 503)
  } finally {
    await transport.close()
  }
})

test('failed listener acquisition leaves the existing loopback owner in place', async () => {
  const owner = await prepareProductionModelTransport({ port: 0 })
  try {
    await assert.rejects(prepareProductionModelTransport({ port: owner.port }), {
      code: 'EADDRINUSE',
    })
    assert.equal((await send(owner.port)).status, 503)
  } finally {
    await owner.close()
  }
})

test('default mode refuses generations and logs only bounded sanitized metadata', async () => {
  const transport = await prepareProductionModelTransport({ port: 0 })
  try {
    const result = await send(transport.port, { value: '{"secret":"never-log"}' })
    assert.equal(result.status, 503)
    assert.equal(transport.requests[0].path, '/v1/responses')
    assert.equal(JSON.stringify(transport.requests).includes('secret'), false)
    assert.equal(JSON.stringify(transport.requests).includes('never-log'), false)
    await send(transport.port, { path: '/private/synthetic-identity?token=never-log' })
    assert.equal(transport.requests[1].path, '<other>')
    assert.equal(JSON.stringify(transport.requests).includes('synthetic-identity'), false)
    assert.equal(JSON.stringify(transport.requests).includes('never-log'), false)
  } finally {
    await transport.close()
  }
})

test('accepts bounded native message metadata without logging it', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    const value = body()
    Object.assign(value.input[1], {
      id: 'synthetic-private-message-id',
      status: 'completed',
      phase: 'final_answer',
      internal_chat_message_metadata_passthrough: {
        turn_id: 'synthetic-private-correlation',
        create_time: 123.5,
        content_item_kinds: ['user_input'],
        content_item_metadata: [{ provenance: { type: 'user' } }],
      },
    })
    const result = await send(transport.port, { value })
    assert.equal(result.status, 200)
    assert.match(result.text, /Synthetic local job completed\./)
    assert.equal(JSON.stringify(transport.requests).includes('synthetic-private-message-id'), false)
    assert.equal(
      JSON.stringify(transport.requests).includes('synthetic-private-correlation'),
      false,
    )
  } finally {
    await transport.close()
  }
})

test('refuses deeply nested metadata without crashing the fixture', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    const metadata = '{"content_item_metadata":' + '['.repeat(8000) + '0' + ']'.repeat(8000) + '}'
    const value = JSON.stringify(body()).replace(
      '"role":"user",',
      '"role":"user","internal_chat_message_metadata_passthrough":' + metadata + ',',
    )
    assert.equal((await send(transport.port, { value })).status, 503)
    assert.equal((await send(transport.port)).status, 200)
  } finally {
    await transport.close()
  }
})

test('accepts native Codex tool declarations but emits only synthetic text', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    const tools = [
      'exec_command',
      'write_stdin',
      'update_plan',
      'apply_patch',
      'view_image',
      'request_user_input',
    ].map((name) => ({
      type: 'function',
      name,
      description: `Native ${name} declaration`,
      parameters: { type: 'object', properties: {} },
    }))
    tools[3] = {
      type: 'custom',
      name: 'apply_patch',
      format: { type: 'grammar', syntax: 'lark', definition: 'start: /.+/' },
    }
    const result = await send(transport.port, { value: body({ tools }) })
    assert.equal(result.status, 200)
    assert.match(result.text, /Synthetic local job completed\./)
    assert.doesNotMatch(result.text, /tool_call|function_call/)
  } finally {
    await transport.close()
  }
})

test('accepts bounded function declarations in varied namespaces without invoking them', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    const functions = ['exec_command', 'write_stdin', 'update_plan', 'view_image'].map((name) => ({
      type: 'function',
      name,
      parameters: { type: 'object', properties: {} },
    }))
    const namespace = {
      type: 'namespace',
      name: 'clock',
      description: 'native',
      tools: functions,
    }
    const response = await send(transport.port, { value: body({ tools: [namespace] }) })
    assert.equal(response.status, 200)
    assert.match(response.text, /Synthetic local job completed\./)
    assert.doesNotMatch(response.text, /function_call|custom_call/)
    assert.equal(JSON.stringify(transport.requests).includes('exec_command'), false)
    for (const tools of [
      [{ ...namespace, name: {} }],
      [{ ...namespace, name: { toString: null } }],
      [
        {
          ...namespace,
          name: 'nested',
          tools: [{ type: 'namespace', name: 'nested', tools: functions }],
        },
      ],
      [{ ...namespace, tools: [{ type: 'function', name: 'bad name' }] }],
      [{ ...namespace, tools: [{ type: 'function', name: 'x'.repeat(65) }] }],
      [
        {
          ...namespace,
          tools: [
            ...functions,
            ...functions,
            ...functions,
            ...functions,
            ...functions,
            ...functions,
            ...functions,
            ...functions,
            ...functions,
          ],
        },
      ],
      [{ ...namespace, tools: [{ ...namespace }] }],
    ]) {
      const result = await send(transport.port, { value: body({ tools }) })
      assert.equal(result.status, 503)
      assert.equal(transport.requests.at(-1).refusal, 'tools')
    }
    assert.equal((await send(transport.port)).status, 200)
    assert.equal(JSON.stringify(transport.requests).includes('native'), false)
    assert.equal(JSON.stringify(transport.requests).includes('exec_command'), false)
  } finally {
    await transport.close()
  }
})

test('rejects invalid declaration shapes without recording declaration names', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    const arbitrarySecret = 'private-secret-tool-name'
    assert.equal(
      (
        await send(transport.port, {
          value: body({ tools: [{ type: 'function', name: arbitrarySecret }] }),
        })
      ).status,
      200,
    )
    for (const tool of [
      { type: 'function', name: 'not a valid identifier' },
      { type: 'custom', name: 'request_user_input' },
    ]) {
      assert.equal((await send(transport.port, { value: body({ tools: [tool] }) })).status, 503)
      assert.equal(transport.requests.at(-1).refusal, 'tools')
      assert.equal(transport.requests.at(-1).toolRefusal, 'identifier')
    }
    assert.equal(JSON.stringify(transport.requests).includes(arbitrarySecret), false)
    assert.equal(JSON.stringify(transport.requests).includes('request_user_input'), false)
  } finally {
    await transport.close()
  }
})

test('refusal diagnostics use bounded categories without recording request data', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    await send(transport.port, { value: body({ model: 'private-model-name' }) })
    const receipt = transport.requests[0]
    assert.equal(receipt.refusal, 'model')
    assert.equal(JSON.stringify(receipt).includes('private-model-name'), false)
  } finally {
    await transport.close()
  }
})

test('fixture diagnostics distinguish input refusals without exposing request data', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    const unknownField = body()
    unknownField.input[1].private_field_name = 'secret-token-value'
    assert.equal((await send(transport.port, { value: unknownField })).status, 503)
    assert.equal(transport.requests.at(-1).refusal, 'input-shape')
    assert.equal(transport.requests.at(-1).inputRefusal, 'message-fields')
    assert.equal(JSON.stringify(transport.requests).includes('private_field_name'), false)
    assert.equal(JSON.stringify(transport.requests).includes('secret-token-value'), false)

    const missingMarker = body()
    missingMarker.input[1].content[0].text = 'ordinary user input'
    assert.equal((await send(transport.port, { value: missingMarker })).status, 503)
    assert.equal(transport.requests.at(-1).inputRefusal, 'marker')

    assert.equal((await send(transport.port, { value: body({ stream: false }) })).status, 503)
    assert.equal(transport.requests.at(-1).refusal, 'input-shape')
    assert.equal(transport.requests.at(-1).inputRefusal, 'stream')
  } finally {
    await transport.close()
  }
})

test('malformed UTF-8 inside gzip does not spend the Responses budget', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    const value = Buffer.from(JSON.stringify(body()))
    value[value.indexOf('Follow')] = 0xff
    assert.equal((await send(transport.port, { value, encoded: true })).status, 503)
    assert.equal(transport.requests[0].refusal, 'encoding')
    assert.equal((await send(transport.port)).status, 200)
    assert.equal((await send(transport.port)).status, 200)
  } finally {
    await transport.close()
  }
})

test('accepts bounded Responses arrays and gzip, returning faithful SSE events', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    const result = await send(transport.port, { value: body(), encoded: true })
    assert.equal(result.status, 200)
    assert.match(result.text, /event: response\.created/)
    assert.match(result.text, /event: response\.output_item\.added/)
    assert.match(result.text, /event: response\.content_part\.added/)
    assert.match(result.text, /event: response\.output_text\.delta/)
    assert.match(result.text, /event: response\.output_text\.done/)
    assert.match(result.text, /event: response\.output_item\.done/)
    assert.match(result.text, /event: response\.completed/)
    assert.match(result.text, /Synthetic local job completed\./)
    assert.equal(transport.requests[0].admitted, true)
    assert.match(transport.requests[0].responseId, /^resp_[a-f0-9]{32}$/)
  } finally {
    await transport.close()
  }
})

test('rejects malformed, tool, wrong model, path, and over-budget generations', async () => {
  const transport = await prepareProductionModelTransport({ port: 0, completionFixture: fixture() })
  try {
    for (const [path, value] of [
      ['/v1/responses/alias', body()],
      ['/v1/responses', body({ model: 'other' })],
      ['/v1/responses', body({ input: [{ type: 'function_call_output', output: 'x' }] })],
      [
        '/v1/responses',
        body({ input: [{ role: 'user', content: [{ type: 'bad', text: 'fixture' }] }] }),
      ],
      ['/v1/responses', body({ tools: [{ type: 'function', name: 'bad name' }] })],
      ['/v1/responses', body({ tools: [{ type: 'mcp', name: 'exec_command' }] })],
      [
        '/v1/responses',
        body({ tools: Array(33).fill({ type: 'function', name: 'exec_command' }) }),
      ],
    ])
      assert.equal((await send(transport.port, { path, value })).status, 503)
    assert.equal((await send(transport.port, { value: body() })).status, 200)
    assert.equal((await send(transport.port, { value: body() })).status, 200)
    assert.equal((await send(transport.port, { value: body() })).status, 503)
  } finally {
    await transport.close()
  }
})

test('held completions release in order and close drains held requests', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completionFixture: { ...fixture(), hold: true },
  })
  try {
    const first = send(transport.port)
    while (transport.pendingCompletionCount < 1)
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(transport.requests[0].admitted, true)
    assert.equal(transport.requests[0].responseId.startsWith('resp_'), true)
    await transport.releaseNextCompletion()
    assert.match((await first).text, /response\.completed/)
  } finally {
    await transport.close()
  }
  await assert.rejects(transport.releaseNextCompletion(), /No pending completion/)

  const draining = await prepareProductionModelTransport({
    port: 0,
    completionFixture: { ...fixture(), hold: true },
  })
  const pending = send(draining.port)
  while (draining.pendingCompletionCount < 1) await new Promise((resolve) => setTimeout(resolve, 5))
  await draining.close()
  await assert.rejects(pending)
  await assert.rejects(draining.releaseNextCompletion(), /No pending completion/)
})

test('completion interfaces cannot be combined, including Claude and a job fixture', async () => {
  const completion = {
    provider: 'claude',
    turns: [{ prompt: 'prompt', reply: 'answer' }],
  }
  await assert.rejects(
    prepareProductionModelTransport({ port: 0, completion, completionFixture: fixture() }),
    /mutually exclusive/,
  )
})

test('rejects malformed hold flags and missing turns in otherwise valid completion sequences', async () => {
  const turn = { prompt: 'prompt', reply: 'answer' }
  for (const completion of [
    { provider: 'claude', hold: 'true', turns: [turn] },
    { provider: 'codex', hold: null, turns: [turn, turn] },
    { provider: 'pi', hold: 0, turns: [turn, turn] },
    { provider: 'claude', turns: new Array(1) },
    { provider: 'pi', hold: true, turns: new Array(1) },
    { provider: 'codex', turns: new Array(1).concat(turn) },
    { provider: 'pi', turns: [turn].concat(new Array(1)) },
  ]) {
    await assert.rejects(async () => {
      const transport = await prepareProductionModelTransport({ port: 0, completion })
      await transport.close()
    }, /Invalid synthetic completion fixture/)
  }
})

test('invalid opt-in fixture fails before binding', async () => {
  await assert.rejects(
    prepareProductionModelTransport({
      port: 0,
      completionFixture: { ...fixture(), model: 'other' },
    }),
    /invalid bounded synthetic completion fixture/,
  )
})

function sendResume(port, { path = '/v1/responses', method = 'POST', body = {}, headers } = {}) {
  const text = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { 'content-length': Buffer.byteLength(text), ...headers },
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

function resumeFrames(text) {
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
    assert.equal((await sendResume(denied.port)).status, 503)
    assert.equal(
      (
        await sendResume(denied.port, {
          path: '/private-credential/v1/responses/secret?token=hidden',
        })
      ).status,
      503,
    )
    assert.deepEqual(
      denied.requests.map((entry) => entry.path),
      ['/v1/responses', '/v1/responses'],
    )
    assert.equal((await sendResume(transport.port, { body: body([null]) })).status, 400)
    assert.equal(
      (
        await sendResume(transport.port, {
          body: body([{ role: 'assistant', content: 'first prompt' }]),
        })
      ).status,
      400,
    )
    assert.equal((await sendResume(transport.port, { body: {} })).status, 400)
    assert.equal(
      (
        await sendResume(transport.port, {
          path: '/private/v1/responses/credential',
          body: body([{ role: 'user', content: 'first prompt' }]),
        })
      ).status,
      400,
    )
    assert.equal(transport.completedCount, 0)
    const first = await sendResume(transport.port, {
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
    assert.equal((await send(transport.port, { value: '{' })).status, 400)
    assert.equal(transport.completedCount, 1)
    assert.equal(transport.validationOutcome, 'refused')
    const parsed = resumeFrames(first.text)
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
      (
        await sendResume(transport.port, {
          body: body([{ role: 'user', content: 'second prompt' }]),
        })
      ).status,
      400,
    )
    const second = await sendResume(transport.port, {
      body: body([
        { role: 'user', content: 'first prompt' },
        { role: 'assistant', content: [{ type: 'output_text', text: 'first answer' }] },
        { role: 'user', content: 'second prompt' },
      ]),
    })
    assert.equal(second.status, 200)
    assert.equal(transport.completedCount, 2)
    assert.equal(transport.validationOutcome, 'complete')
    await assert.rejects(sendResume(transport.port, { body: 'x'.repeat(100_000) }))
    assert.equal(transport.requests.at(-1).completion, 'oversized')
    assert.equal(transport.validationOutcome, 'complete')
    assert.equal(
      (
        await sendResume(transport.port, {
          body: body([{ role: 'user', content: 'second prompt' }]),
        })
      ).status,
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

test('Claude background turns require the exact final prompt after native reminders', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: {
      provider: 'claude',
      background: true,
      turns: [{ prompt: 'expected', reply: 'answer' }],
    },
  })
  const send = (...blocks) =>
    sendResume(transport.port, {
      path: '/v1/messages?beta=true',
      body: {
        model: 'x',
        max_tokens: 1,
        stream: true,
        messages: [{ role: 'user', content: blocks.map((text) => ({ type: 'text', text })) }],
      },
    })
  try {
    const reminder = '<system-reminder>local fixture</system-reminder>'
    assert.equal((await send('unexpected', 'expected')).status, 400)
    assert.equal((await send(reminder, 'prefix expected')).status, 400)
    assert.equal((await send(reminder, reminder, 'expected')).status, 200)
    assert.equal((await send(reminder, 'expected')).status, 400)
    assert.equal(transport.completedCount, 1)
  } finally {
    await transport.close()
  }
})

test('Claude turn receipts preserve empty and sampled system context', async () => {
  const blocks = Array.from({ length: 65 }, () => ({ type: 'text', text: 'private context' }))
  blocks.at(-1).text = ''
  for (const system of [undefined, '', 'context', [], blocks.slice(0, 1), blocks]) {
    const transport = await prepareProductionModelTransport({
      port: 0,
      completion: { provider: 'claude', turns: [{ prompt: 'prompt', reply: 'answer' }] },
    })
    try {
      const response = await sendResume(transport.port, {
        path: '/v1/messages',
        body: {
          model: 'x',
          max_tokens: 1,
          stream: true,
          messages: [{ role: 'user', content: 'prompt' }],
          system,
        },
      })
      assert.equal(response.status, 200)
      const receipt = { ...transport, cancelled: false }
      assert.equal(hasProductionClaudeTurnReceipt(receipt), true)
      const undersized = structuredClone(receipt.requests)
      undersized[0].bytes--
      assert.equal(hasProductionClaudeTurnReceipt({ ...receipt, requests: undersized }), false)
      assert.doesNotMatch(JSON.stringify(receipt.requests), /private context/)
      if (system !== blocks) continue
      const { systemBlocks } = receipt.requests[0].claudeRequestShape
      for (const change of [
        { systemLength: 0 },
        { systemBlockCount: -1 },
        { systemBlockCount: 8192 },
        { systemBlocks: systemBlocks.slice(1) },
        { systemBlocks: [{ type: 'other', textLength: 0 }, ...systemBlocks.slice(1)] },
        { systemBlocks: [{ type: 'text', textLength: -1 }, ...systemBlocks.slice(1)] },
        {
          systemBlocks: [
            { type: 'text', textLength: receipt.requests[0].bytes },
            ...systemBlocks.slice(1),
          ],
        },
      ]) {
        const requests = structuredClone(receipt.requests)
        Object.assign(requests[0].claudeRequestShape, change)
        assert.equal(hasProductionClaudeTurnReceipt({ ...receipt, requests }), false)
      }
    } finally {
      await transport.close()
    }
  }
})

for (const cancelled of [false, true]) {
  test(`Claude turn receipt requires one fully received ${cancelled ? 'cancelled' : 'completed'} generation`, async () => {
    const transport = await prepareProductionModelTransport({
      port: 0,
      completion: {
        provider: 'claude',
        hold: cancelled,
        turns: [{ prompt: 'prompt', reply: 'answer' }],
      },
    })
    try {
      const body = {
        model: 'x',
        max_tokens: 1,
        stream: true,
        messages: [{ role: 'user', content: 'prompt' }],
        system: '',
      }
      body.system = 'x'.repeat(65536 - Buffer.byteLength(JSON.stringify(body)))
      const path = cancelled ? '/v1/messages?beta=true' : '/v1/messages'
      const response = sendResume(transport.port, { path, body })
      if (cancelled) {
        const rejected = assert.rejects(response)
        const deadline = Date.now() + 5000
        while (!transport.pendingCompletionCount && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 5))
        await transport.close()
        await rejected
      } else assert.equal((await response).status, 200)
    } finally {
      await transport.close()
    }
    const { requests, completedCount, pendingCompletionCount, validationOutcome } = transport
    const receipt = {
      requests,
      completedCount,
      pendingCompletionCount,
      validationOutcome,
      cancelled,
    }
    assert.equal(requests[0].bytes, 65536)
    assert(hasProductionClaudeTurnReceipt(receipt))
    const { claudeRequestShape } = requests[0]
    const [user] = claudeRequestShape.userContent
    for (const change of [
      { systemType: 'null' },
      { systemType: undefined },
      { systemLength: -1 },
      { systemLength: 65537 },
      { systemLength: 65535 },
      { systemBlockCount: 0 },
      { systemBlocks: [] },
      { stream: false },
      { stream: 'true' },
      { stream: undefined },
      { modelType: 'null' },
      { modelType: undefined },
      { maxTokensType: 'string' },
      { maxTokensType: undefined },
      { messageCount: 2 },
      { roles: ['assistant'] },
      { roles: ['user', 'assistant'] },
      { expectedPromptUserIndex: null },
      { expectedPromptUserIndex: 1 },
      { userContent: undefined },
      { userContent: [] },
      { userContent: [user, user] },
      { userContent: [null] },
      { userContent: [{ ...user, exactExpectedPrompt: false }] },
      { userContent: [{ ...user, containsExpectedPrompt: false }] },
      { userContent: [{ ...user, exactExpectedPrompt: 1 }] },
      { userContent: [{ ...user, containsExpectedPrompt: undefined }] },
      { userContent: [{ ...user, textLength: 0 }] },
      { userContent: [{ ...user, textLength: 4097 }] },
      { userContent: [{ ...user, textLength: 1.5 }] },
      { userContent: [{ ...user, contentType: 'object' }] },
      { userContent: [{ ...user, contentType: 'string', blockCount: 1 }] },
      { userContent: [{ ...user, contentType: 'array', blockCount: 0, blocks: [] }] },
      { userContent: [{ ...user, contentType: 'array', blockCount: 1, blocks: [] }] },
    ]) {
      const request = { ...requests[0], claudeRequestShape: { ...claudeRequestShape, ...change } }
      assert.equal(
        hasProductionClaudeTurnReceipt({ ...receipt, requests: [request] }),
        false,
        JSON.stringify(change),
      )
    }
    for (const key of Object.keys(claudeRequestShape.predicates)) {
      for (const value of key === 'betaRouteAlias' ? [undefined, 'false'] : [undefined, false, 1]) {
        const predicates = { ...claudeRequestShape.predicates, [key]: value }
        const request = {
          ...requests[0],
          claudeRequestShape: { ...claudeRequestShape, predicates },
        }
        assert.equal(
          hasProductionClaudeTurnReceipt({ ...receipt, requests: [request] }),
          false,
          key,
        )
      }
    }
    for (const change of [
      { requests: [] },
      { requests: [...requests, ...requests] },
      { pendingCompletionCount: 1 },
      { completedCount: 1 - completedCount },
      { validationOutcome: undefined },
      { validationOutcome: 'pending' },
      { cancelled: !cancelled },
      { cancelled: undefined },
      { cancelled: null },
      { cancelled: Number(cancelled) },
      { cancelled: 'false' },
    ])
      assert(!hasProductionClaudeTurnReceipt({ ...receipt, ...change }))
    for (const change of [
      { method: 'GET' },
      { path: '/v1/responses' },
      { admitted: 1 },
      { claudeRequestShape: undefined },
      { claudeRequestShape: {} },
      { bytes: undefined },
      { bytes: 0 },
      { bytes: -1 },
      { bytes: 1.5 },
      { bytes: '97' },
      { bytes: 65535 },
      { bytes: 65537 },
      { completion: 'incomplete' },
      { generation: 'pending' },
    ])
      assert(
        !hasProductionClaudeTurnReceipt({ ...receipt, requests: [{ ...requests[0], ...change }] }),
      )
  })
}

test('Claude receipts preserve split text and the capped text-block sample', async () => {
  const prompt = 'p'.repeat(65)
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: { provider: 'claude', turns: [{ prompt, reply: 'answer' }] },
  })
  try {
    const response = await sendResume(transport.port, {
      path: '/v1/messages?beta=true',
      body: {
        model: 'x',
        max_tokens: 1,
        stream: true,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '' },
              { type: 'text', text: 'p'.repeat(64) },
              ...Array.from({ length: 63 }, () => ({ type: 'text', text: '' })),
              { type: 'text', text: 'p' },
            ],
          },
        ],
      },
    })
    assert.equal(response.status, 200)
    const receipt = {
      requests: transport.requests,
      completedCount: transport.completedCount,
      pendingCompletionCount: transport.pendingCompletionCount,
      validationOutcome: transport.validationOutcome,
      cancelled: false,
    }
    assert.equal(hasProductionClaudeTurnReceipt(receipt), true)
    const undersized = structuredClone(receipt.requests)
    undersized[0].bytes--
    assert.equal(hasProductionClaudeTurnReceipt({ ...receipt, requests: undersized }), false)
    const [user] = transport.requests[0].claudeRequestShape.userContent
    assert.equal(user.contentType, 'array')
    assert.equal(user.textLength, 65)
    assert.equal(user.blockCount, 66)
    assert.equal(user.blocks.length, 64)
    assert.equal(user.blocks[0].textLength, 0)
    for (const change of [
      { blockCount: 64 },
      { blockCount: 8192 },
      { textLength: 63 },
      { blocks: user.blocks.slice(1) },
      { blocks: [{ type: 'other', textLength: 0 }, ...user.blocks.slice(1)] },
      { blocks: [{ type: 'text', textLength: -1 }, ...user.blocks.slice(1)] },
    ]) {
      const requests = structuredClone(receipt.requests)
      Object.assign(requests[0].claudeRequestShape.userContent[0], change)
      assert.equal(hasProductionClaudeTurnReceipt({ ...receipt, requests }), false)
    }
    assert.doesNotMatch(JSON.stringify(transport.requests), /p{20}/)
  } finally {
    await transport.close()
  }
})

test('held Claude duplicate and disconnected clients cannot complete or retain a turn', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: {
      provider: 'claude',
      turns: [{ prompt: 'prompt', reply: 'answer' }],
      hold: true,
    },
  })
  const requestBody = {
    model: 'claude-fixture',
    max_tokens: 32,
    stream: true,
    messages: [{ role: 'user', content: 'prompt' }],
  }
  try {
    const held = sendResume(transport.port, { path: '/v1/messages', body: requestBody })
    const deadline = Date.now() + 5000
    while (transport.pendingCompletionCount !== 1 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(transport.pendingCompletionCount, 1)
    assert.equal(transport.completedCount, 0)
    assert.equal(transport.validationOutcome, 'pending')
    assert.equal(
      (await sendResume(transport.port, { path: '/v1/messages', body: requestBody })).status,
      400,
    )
    assert.equal(transport.completedCount, 0)
    assert.notEqual(transport.validationOutcome, 'complete')
    const cancelled = assert.rejects(held)
    let drained = false
    const owner = transport.close().then(() => {
      drained = true
    })
    await transport.close()
    const drainedOnReturn = drained
    await Promise.all([owner, cancelled])
    assert.equal(drainedOnReturn, true)
    assert.equal(transport.requests[0].generation, 'cancelled')
    assert.equal(transport.validationOutcome, 'incomplete')
    const replacement = await prepareProductionModelTransport({ port: transport.port })
    try {
      await transport.close()
      assert.equal((await send(replacement.port)).status, 503)
    } finally {
      await replacement.close()
    }
    assert.equal(transport.pendingCompletionCount, 0)
    await assert.rejects(transport.releaseNextCompletion(), /No pending completion/)
  } finally {
    await transport.close()
  }
})

test('Claude refuses malformed UTF-8 but accepts a literal replacement character on retry', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: { provider: 'claude', turns: [{ prompt: 'allowed', reply: 'answer' }] },
  })
  const path = '/v1/messages'
  const value = {
    model: 'claude-fixture',
    max_tokens: 32,
    stream: true,
    system: 'private-context-�界',
    messages: [{ role: 'user', content: 'allowed' }],
  }
  try {
    const malformed = Buffer.from(JSON.stringify(value))
    malformed[malformed.indexOf('界')] = 0xff
    const refused = await send(transport.port, { path, value: malformed })
    assert.equal(refused.status, 400)
    assert(!JSON.stringify([refused, transport.requests]).includes('private-context'))
    assert.equal((await send(transport.port, { path, value })).status, 200)
    assert.equal((await send(transport.port, { path, value: malformed })).status, 400)
    assert.equal(transport.requests.at(-1).generation, 'refused')
    assert.equal(transport.completedCount, 1)
    assert.equal(transport.validationOutcome, 'complete')
  } finally {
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
    for (const messages of [
      [],
      [{ role: 'system', content: 'context' }],
      [...requestBody.messages, null],
      [...requestBody.messages, { content: 'extra' }],
    ]) {
      const invalid = await sendResume(transport.port, {
        path: '/v1/messages',
        body: { ...requestBody, messages },
      })
      assert.equal(invalid.status, 400)
      const { predicates } = transport.requests.at(-1).claudeRequestShape
      assert.equal(predicates.exactPrompt, false)
      assert.equal(predicates.roles, false)
    }
    const unknownMetadata = await sendResume(transport.port, {
      path: '/v1/messages',
      body: {
        ...requestBody,
        system: [{ type: 'privateSystem83' }],
        messages: [
          { role: 'privateRole83' },
          { role: 'assistant', content: 'previous' },
          { role: 'user', content: [{ type: 'text', text: 'sample' }, { type: 'privateBlock83' }] },
        ],
      },
    })
    assert.equal(unknownMetadata.status, 400)
    const refused = transport.requests.at(-1)
    assert.doesNotMatch(JSON.stringify(refused), /private(Role|Block|System)83/)
    assert.deepEqual(refused.claudeRequestShape.roles, ['other', 'assistant', 'user'])
    assert.deepEqual(refused.claudeRequestShape.userContent[0].blocks, [
      { type: 'text', textLength: 6 },
      { type: 'other', textLength: null },
    ])
    assert.equal(refused.claudeRequestShape.systemBlocks[0].type, 'other')
    const withExtraMessage = await sendResume(transport.port, {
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
    const diagnostic = transport.requests.at(-1).claudeRequestShape
    assert.equal(diagnostic.predicates.messageCount, false)
    assert.equal(diagnostic.predicates.exactPrompt, false)
    assert.equal(diagnostic.stream, true)
    assert.equal(diagnostic.userContent[0].containsExpectedPrompt, false)
    assert.equal(JSON.stringify(diagnostic).includes('local background prompt'), false)
    assert.equal(
      (
        await sendResume(transport.port, {
          path: '/v1/messages',
          body: { ...requestBody, messages: [{ role: 'user', content: 'different prompt' }] },
        })
      ).status,
      400,
    )
    assert.equal(
      (
        await sendResume(transport.port, {
          path: '/v1/messages',
          body: { ...requestBody, system: { text: 'not valid system metadata' } },
        })
      ).status,
      400,
    )
    assert.equal(transport.completedCount, 0)
    const reply = await sendResume(transport.port, { path: '/v1/messages', body: requestBody })
    assert.equal(reply.status, 200)
    assert.equal(transport.completedCount, 1)
    assert.equal(transport.validationOutcome, 'complete')
    const parsed = resumeFrames(reply.text).map((frame) => ({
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
      (await sendResume(transport.port, { path: '/v1/messages', body: requestBody })).status,
      400,
    )
  } finally {
    await transport.close()
  }
})

test('Claude completion is withheld until explicitly released and cannot be replayed', async () => {
  const completion = {
    provider: 'claude',
    hold: true,
    turns: [{ prompt: 'held prompt', reply: 'held answer' }],
  }
  const transport = await prepareProductionModelTransport({ port: 0, completion })
  completion.hold = false
  completion.turns[0].prompt = 'changed prompt'
  completion.turns[0].reply = 'changed answer'
  completion.turns.push({ prompt: 'extra prompt', reply: 'extra answer' })
  const body = {
    model: 'claude-fixture',
    max_tokens: 32,
    stream: true,
    messages: [{ role: 'user', content: 'held prompt' }],
  }
  try {
    const pending = sendResume(transport.port, { path: '/v1/messages', body })
    const deadline = Date.now() + 2000
    while (transport.pendingCompletionCount !== 1 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(transport.pendingCompletionCount, 1)
    assert.equal(transport.completedCount, 0)
    assert.equal(transport.validationOutcome, 'pending')
    assert.equal(transport.requests[0].admitted, true)
    assert.equal((await sendResume(transport.port, { path: '/v1/messages', body })).status, 400)
    assert.equal(transport.requests[1].admitted, false)
    await transport.releaseNextCompletion()
    const reply = await pending
    assert.equal(reply.status, 200)
    assert.match(reply.text, /held answer/)
    assert.equal(transport.completedCount, 1)
    assert.equal(transport.validationOutcome, 'complete')
    assert.equal((await sendResume(transport.port, { path: '/v1/messages', body })).status, 400)
    body.messages[0].content = 'undefined'
    assert.equal((await sendResume(transport.port, { path: '/v1/messages', body })).status, 400)
    assert.equal(
      transport.requests.at(-1).claudeRequestShape.userContent[0].containsExpectedPrompt,
      false,
    )
    body.messages[0].content = 'extra prompt'
    assert.equal((await sendResume(transport.port, { path: '/v1/messages', body })).status, 400)
  } finally {
    await transport.close()
  }
})

test('Claude accepts one trailing native text context and the exact beta route alias', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: {
      provider: 'claude',
      turns: [{ prompt: 'native prompt', reply: 'native answer' }],
    },
  })
  try {
    const reply = await sendResume(transport.port, {
      path: '/v1/messages?beta=true',
      body: {
        model: 'claude-fixture',
        max_tokens: 32,
        stream: true,
        system: [
          { type: 'text', text: 'Native system context', cache_control: { type: 'ephemeral' } },
        ],
        messages: [
          { role: 'user', content: 'native prompt' },
          { role: 'system', content: 'native trailing context' },
        ],
      },
    })
    assert.equal(reply.status, 200)
    const events = resumeFrames(reply.text).map((frame) => JSON.parse(frame.data))
    assert.equal(
      events.find((event) => event.type === 'content_block_delta').delta.text,
      'native answer',
    )
    assert.equal(transport.requests[0].claudeRequestShape.predicates.betaRouteAlias, true)
    assert.equal(transport.requests[0].claudeRequestShape.predicates.roles, true)
    assert.equal(transport.requests[0].claudeRequestShape.predicates.exactPrompt, true)
    assert.equal(
      transport.requests[0].claudeRequestShape.userContent[0].containsExpectedPrompt,
      true,
    )
  } finally {
    await transport.close()
  }
})

test('Claude refuses malformed extra messages and noncanonical route queries without consuming its turn', async () => {
  const transport = await prepareProductionModelTransport({
    port: 0,
    completion: {
      provider: 'claude',
      turns: [{ prompt: 'native prompt', reply: 'native answer' }],
    },
  })
  const base = {
    model: 'claude-fixture',
    max_tokens: 32,
    stream: true,
    messages: [{ role: 'user', content: 'native prompt' }],
  }
  try {
    for (const messages of [
      [null],
      [...base.messages, null],
      [...base.messages, { role: 'system', content: '' }],
      [
        ...base.messages,
        { role: 'system', content: 'context' },
        { role: 'system', content: 'again' },
      ],
      [{ role: 'system', content: 'misplaced' }, ...base.messages],
      [...base.messages, { role: 'system', content: [{ type: 'image', source: {} }] }],
      [...base.messages, { role: 'system', content: [{ type: 'input_text', text: 'context' }] }],
      [...base.messages, { role: 'system', content: [{ type: 'output_text', text: 'context' }] }],
      [...base.messages, { role: 'user', content: 'extra' }],
      [...base.messages, { role: 'developer', content: 'extra' }],
      [...base.messages, { role: 'assistant', content: 'extra' }],
      [...base.messages, { role: 'tool', content: 'extra' }],
    ])
      assert.equal(
        (await sendResume(transport.port, { path: '/v1/messages', body: { ...base, messages } }))
          .status,
        400,
      )
    assert.doesNotMatch(JSON.stringify(transport.requests), /native prompt/)
    for (const path of [
      '/v1/messages?beta=false',
      '/v1/messages?beta=true&beta=true',
      '/v1/messages?beta=true&other=x',
      '/v1/messages?other=x',
    ])
      assert.equal((await sendResume(transport.port, { path, body: base })).status, 400)
    assert.equal(transport.completedCount, 0)
    assert.equal(
      (await sendResume(transport.port, { path: '/v1/messages', body: base })).status,
      200,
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
    const reply = await sendResume(transport.port, {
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
    const events = resumeFrames(reply.text).map((frame) => JSON.parse(frame.data))
    assert.equal(
      events.find((event) => event.type === 'content_block_delta').delta.text,
      'native answer',
    )
    assert.equal(events.at(-1).type, 'message_stop')
  } finally {
    await transport.close()
  }
})

test('unsupported HTTP expectations count as consent traffic without admitting a turn', async () => {
  const transport = await prepareProductionModelTransport({ port: 0 })
  try {
    const result = await sendResume(transport.port, {
      path: '/v1/messages?token=private-marker',
      headers: { Expect: 'private-marker' },
    })
    assert.equal(result.status, 417)
    assert.equal(transport.requests.length, 1)
    assert.equal(transport.requests[0].path, '/v1/messages')
    assert.equal(transport.requests[0].admitted, false)
    assert(!JSON.stringify(transport.requests).includes('private-marker'))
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
    await assert.rejects(
      new Promise((resolve, reject) => {
        request(transport.endpoint, {
          method: 'CONNECT',
          path: 'private-marker.invalid:443',
          headers: { 'Proxy-Authorization': 'private-marker' },
          signal: AbortSignal.timeout(3000),
        })
          .on('connect', (_, socket) => {
            socket.destroy()
            resolve()
          })
          .on('error', reject)
          .end('private-marker')
      }),
      { code: 'ECONNRESET' },
    )
    assert.equal(transport.requests.length, 1)
    assert.equal(transport.requests[0].method, 'CONNECT')
    assert.equal(transport.requests[0].admitted, false)
    assert(!JSON.stringify(transport.requests).includes('private-marker'))
    for (const expect of [undefined, '100-continue', 'unsupported']) {
      const before = transport.requests.length
      const statuses = []
      const connection = await new Promise((resolve, reject) => {
        request(transport.endpoint, {
          method: 'POST',
          path: '/v1/messages?token=private-marker',
          setHost: false,
          headers: { 'X-Private': 'private-marker', ...(expect && { Expect: expect }) },
          signal: AbortSignal.timeout(3000),
        })
          .on('information', (info) => statuses.push(info.statusCode))
          .on('response', (response) => {
            statuses.push(response.statusCode)
            response.resume()
            resolve(response.headers.connection)
          })
          .on('error', reject)
          .end(JSON.stringify({ ...body, system: 'private-marker' }))
      })
      assert.equal(connection, 'close')
      assert.deepEqual(statuses, [400])
      assert.equal(transport.requests.length, before + 1)
      assert.equal(transport.requests.at(-1).admitted, false)
      assert(!JSON.stringify(transport.requests).includes('private-marker'))
    }
    const rejected = await sendResume(transport.port, {
      path: '/v1/messages',
      headers: { Expect: 'unsupported' },
      body,
    })
    assert.equal(rejected.status, 417)
    assert.equal(transport.completedCount, 0)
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
    const oversized = await sendResume(transport.port, {
      path: '/v1/messages',
      body: { ...body, system: 'x'.repeat(100_000) },
    }).catch(() => null)
    assert.notEqual(oversized?.status, 200)
    const traffic = 40
    for (let index = 0; index < traffic; index++) {
      assert.equal(
        (
          await sendResume(transport.port, {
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
    assert.equal((await sendResume(transport.port, { path: '/v1/messages', body })).status, 200)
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
    const response = await sendResume(transport.port, {
      path: '/v1/responses',
      body: { stream: true, messages: [{ role: 'user', content: 'one' }] },
    })
    assert.equal(response.status, 400)
    const reply = await sendResume(transport.port, {
      path: '/v1/chat/completions',
      body: { stream: true, messages: [{ role: 'user', content: 'one' }] },
    })
    assert.equal(reply.status, 200)
    const parsed = resumeFrames(reply.text)
      .filter((frame) => frame.data && frame.data !== '[DONE]')
      .map((frame) => JSON.parse(frame.data))
    assert(parsed.some((frame) => frame.choices[0].delta.content === 'answer one'))
    const missingContext = await sendResume(transport.port, {
      path: '/v1/chat/completions',
      body: { stream: true, messages: [{ role: 'user', content: 'two' }] },
    })
    assert.equal(missingContext.status, 400)
    const second = await sendResume(transport.port, {
      path: '/v1/chat/completions',
      body: {
        stream: true,
        messages: [
          { role: 'user', content: 'one' },
          { role: 'assistant', content: 'answer one' },
          { role: 'user', content: 'two' },
        ],
      },
    })
    assert.equal(second.status, 200)
    assert.equal(
      (
        await sendResume(transport.port, {
          path: '/v1/chat/completions',
          body: { stream: true, messages: [{ role: 'user', content: 'two' }] },
        })
      ).status,
      400,
    )
  } finally {
    await transport.close()
  }
})

test('held Pi RPC fixture admits one exact local chat completion before release', async () => {
  const completion = {
    provider: 'pi',
    hold: true,
    cwd: '/synthetic/alpha',
    turns: [
      {
        prompt: 'Holi synthetic Pi RPC job notification fixture',
        reply: 'Synthetic local Pi RPC completed.',
      },
    ],
  }
  const transport = await prepareProductionModelTransport({ port: 0, completion })
  try {
    const result = send(transport.port, {
      path: '/v1/chat/completions',
      value: {
        model: 'fixture-model',
        stream: true,
        messages: [{ role: 'user', content: completion.turns[0].prompt }],
      },
    })
    const deadline = Date.now() + 5000
    while (transport.pendingCompletionCount === 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(transport.requests.length, 1)
    assert.equal(transport.requests[0].generation, 'pending')
    assert.equal(transport.pendingCompletionCount, 1)
    assert.equal(transport.completedCount, 0)
    await transport.releaseNextCompletion()
    assert.equal((await result).status, 200)
    assert.equal(transport.completedCount, 1)
    assert.equal(transport.validationOutcome, 'complete')
  } finally {
    await transport.close()
  }
})

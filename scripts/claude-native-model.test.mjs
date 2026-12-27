import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startModelServer } from './claude-native-model.mjs'

const body = JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'hello' }] })
const close = (model) => {
  model.server.closeAllConnections()
  return new Promise((resolve) => model.server.close(resolve))
}

test(
  'invalid traffic does not consume the held response and abort permits recovery',
  { timeout: 5000 },
  async (t) => {
    const model = await startModelServer({ holdFirstResponse: true })
    t.after(() => close(model))
    const url = 'http://127.0.0.1:' + model.port + '/v1/messages'
    assert.equal((await fetch(url, { method: 'POST', body: '{' })).status, 400)
    assert.equal(
      (await fetch(url, { method: 'POST', body: JSON.stringify({ model: 'fixture' }) })).status,
      404,
    )
    assert.equal((await fetch(url + '/unsupported', { method: 'POST', body })).status, 404)
    const controller = new AbortController()
    const response = await fetch(url, { method: 'POST', body, signal: controller.signal })
    assert.equal(response.status, 200)
    const reader = response.body.getReader()
    const chunk = await reader.read()
    assert.match(new TextDecoder().decode(chunk.value), /Synthetic response underway/)
    controller.abort()
    const deadline = Date.now() + 1000
    while (!model.streams[0].closed && Date.now() < deadline) await delay(5)
    assert.equal(model.streams[0].closed, true)
    assert.equal(model.streams[0].completed, false)
    const recovery = await fetch(url, { method: 'POST', body })
    assert.match(await recovery.text(), /Fixture response/)
    assert.equal(model.streams[1].completed, true)
    assert.equal(model.requestCount, 5)
  },
)

test('only the targeted background prompt holds the stream open', { timeout: 5000 }, async (t) => {
  const model = await startModelServer({ scopedPrompt: 'turn', holdFirstResponse: true })
  t.after(() => close(model))
  const submit = (role, text) =>
    fetch('http://127.0.0.1:' + model.port + '/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'fixture',
        messages: [
          { role: 'user', content: 'turn' },
          { role: 'assistant', content: 'old reply' },
          {
            role,
            content: [
              { type: 'text', text: '<system-reminder>context</system-reminder>' },
              { type: 'text', text },
            ],
          },
          { role: 'system', content: 'SessionStart:startup' },
        ],
      }),
    })
  for (const [role, text] of [
    ['user', 'label turn'],
    ['assistant', 'turn'],
  ])
    assert.match(await (await submit(role, text)).text(), /message_stop/)
  const held = await submit('user', 'turn')
  assert.match(
    new TextDecoder().decode((await held.body.getReader().read()).value),
    /Synthetic response underway/,
  )
  assert.match(await (await submit('user', 'turn')).text(), /message_stop/)
})

test('default callers receive an immediately completed response', async (t) => {
  const model = await startModelServer()
  t.after(() => close(model))
  const url = 'http://127.0.0.1:' + model.port + '/v1/messages'
  assert.equal((await fetch(url.replace('/v1/messages', '/probe'))).status, 404)
  const response = await fetch(url, { method: 'POST', body })
  assert.equal(response.status, 200)
  assert.match(await response.text(), /message_stop/)
  assert.equal(model.streams[0].completed, true)
})

test('explicit scroll fixture prompt returns bounded numbered rows and recovery URLs', async (t) => {
  const model = await startModelServer()
  t.after(() => close(model))
  const response = await fetch('http://127.0.0.1:' + model.port + '/v1/messages', {
    method: 'POST',
    body: JSON.stringify({
      model: 'fixture',
      messages: [{ role: 'user', content: 'f show synthetic scroll fixture' }],
    }),
  })
  const text = await response.text()
  for (let index = 1; index <= 160; index++) {
    const marker = 'HOLI_SCROLL_ROW_' + String(index).padStart(3, '0')
    assert.equal(text.match(new RegExp(marker, 'g'))?.length, 1)
    assert.ok(text.indexOf(marker) < text.indexOf('http://example.invalid/holi-1169-recovery'))
  }
  assert.match(text, /http:\/\/example\.invalid\/holi-1169-recovery/)
  assert.match(text, /https:\/\/example\.invalid\/holi-1169-recovery/)
})

test('only an explicit last-user text-block prompt selects the scroll transcript', async (t) => {
  const model = await startModelServer()
  t.after(() => close(model))
  const prompt = 'f show synthetic scroll fixture'
  const cases = [
    [{ role: 'user', content: [{ type: 'text', text: prompt }] }, true],
    [{ role: 'user', content: [{ type: 'tool_result', content: prompt }] }, false],
    [{ role: 'assistant', content: [{ type: 'text', text: prompt }] }, false],
    [{ role: 'user', content: [{ type: 'text', text: prompt + ' unrelated' }] }, false],
  ]
  for (const [message, selected] of cases) {
    const response = await fetch('http://127.0.0.1:' + model.port + '/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'fixture', messages: [message] }),
    })
    const text = await response.text()
    assert.equal(text.includes('HOLI_SCROLL_ROW_160'), selected)
  }
  const response = await fetch('http://127.0.0.1:' + model.port + '/v1/messages', {
    method: 'POST',
    body: JSON.stringify({
      model: 'fixture',
      messages: [
        { role: 'user', content: prompt },
        { role: 'assistant', content: 'previous response' },
        { role: 'user', content: 'different current request' },
      ],
    }),
  })
  assert.doesNotMatch(await response.text(), /HOLI_SCROLL_ROW_160/)
})

test('opt-in native hint response includes a URL and inert permission prose', async (t) => {
  const model = await startModelServer({ responseScenario: 'native-link-hint' })
  t.after(() => close(model))
  const response = await fetch('http://127.0.0.1:' + model.port + '/v1/messages', {
    method: 'POST',
    body,
  })
  const text = await response.text()
  assert.match(text, /https:\/\/example\.invalid\/holi-1169-recovery/)
  assert.match(text, /Permission denied; approval required/)
  assert.match(text, /fixture-command-name/)
  assert.doesNotMatch(text, /Allow this command\?|rm -rf/)
})

test('tool scenario streams ordered Bash input deltas and accepts only a valid last-user result', async (t) => {
  const model = await startModelServer({ responseScenario: 'bash-tool-use' })
  t.after(() => close(model))
  const url = 'http://127.0.0.1:' + model.port + '/v1/messages'
  const events = async (payload) => {
    const response = await fetch(url, { method: 'POST', body: JSON.stringify(payload) })
    const text = await response.text()
    return text
      .trim()
      .split(/\n\n/)
      .map((frame) => {
        const event = frame.match(/^event: (.+)$/m)?.[1]
        const data = frame.match(/^data: (.+)$/m)?.[1]
        return { event, data: data ? JSON.parse(data) : null }
      })
  }
  const first = await events(JSON.parse(body))
  const toolStart = first.findIndex(
    (frame) =>
      frame.event === 'content_block_start' && frame.data.content_block?.type === 'tool_use',
  )
  const delta = first.findIndex(
    (frame) =>
      frame.event === 'content_block_delta' && frame.data.delta?.type === 'input_json_delta',
  )
  const toolStop = first.findIndex(
    (frame) => frame.event === 'content_block_stop' && frame.data.index === 0,
  )
  assert.ok(toolStart >= 0 && delta > toolStart && toolStop > delta)
  assert.deepEqual(first[toolStart].data.content_block.input, {})
  assert.deepEqual(JSON.parse(first[delta].data.delta.partial_json), {
    command: 'printf holi-fixture',
  })
  assert.equal(
    first.find((frame) => frame.event === 'message_delta').data.delta.stop_reason,
    'tool_use',
  )
  const invalid = await fetch(url, { method: 'POST', body: JSON.stringify({ model: 'fixture' }) })
  assert.equal(invalid.status, 404)
  const unrelated = await events({
    model: 'fixture',
    messages: [
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'other', content: 'ok' }] },
    ],
  })
  assert.equal(
    unrelated.some((frame) => frame.data.content_block?.type === 'tool_use'),
    true,
  )
  const invalidHistory = await events({
    model: 'fixture',
    messages: [
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'fixture_bash_1', content: 'ok' }],
      },
      { role: 'assistant', content: 'continue' },
      { role: 'user', content: 'follow up' },
    ],
  })
  assert.equal(
    invalidHistory.some((frame) => frame.data.content_block?.type === 'tool_use'),
    true,
  )
  const invalidContent = await events({
    model: 'fixture',
    messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'fixture_bash_1' }] }],
  })
  assert.equal(
    invalidContent.some((frame) => frame.data.content_block?.type === 'tool_use'),
    true,
  )
  const wrongRole = await events({
    model: 'fixture',
    messages: [
      {
        role: 'assistant',
        content: [{ type: 'tool_result', tool_use_id: 'fixture_bash_1', content: 'ok' }],
      },
    ],
  })
  assert.equal(
    wrongRole.some((frame) => frame.data.content_block?.type === 'tool_use'),
    true,
  )
  const matching = await events({
    model: 'fixture',
    messages: [
      { role: 'assistant', content: [{ type: 'tool_use', id: 'fixture_bash_1', name: 'Bash' }] },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'fixture_bash_1', content: 'holi-fixture' }],
      },
    ],
  })
  assert.equal(
    matching.some((frame) => frame.data.delta?.text === 'Fixture tool completed.'),
    true,
  )
  const completed = await events({
    model: 'fixture',
    messages: [
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'fixture_bash_1', content: 'ok' }],
      },
    ],
  })
  assert.equal(
    completed.some((frame) => frame.data.content_block?.type === 'tool_use'),
    false,
  )
  for (const frames of [matching, completed]) {
    assert.equal(
      frames.find((frame) => frame.event === 'message_delta').data.delta.stop_reason,
      'end_turn',
    )
    assert.equal(frames.at(-1).event, 'message_stop')
  }
})

test('aggregate body and request bounds fail without producing model success', async (t) => {
  const oversized = await startModelServer()
  t.after(() => close(oversized))
  const result = await fetch('http://127.0.0.1:' + oversized.port + '/v1/messages', {
    method: 'POST',
    body: 'x'.repeat(2_000_001),
  })
  assert.equal(result.status, 500)
  assert.equal(oversized.streams.length, 0)
  assert.match(oversized.handlerError.message, /body bound/)
  const counted = await startModelServer()
  t.after(() => close(counted))
  let response
  for (let index = 0; index < 9; index++) {
    response = await fetch('http://127.0.0.1:' + counted.port + '/probe')
    await response.text()
  }
  assert.equal(response.status, 500)
  assert.equal(counted.streams.length, 0)
  assert.match(counted.handlerError.message, /request count/)
})

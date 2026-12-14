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

test('tool scenario streams one harmless Bash call then completes only its matching result', async (t) => {
  const model = await startModelServer({ responseScenario: 'bash-tool-use' })
  t.after(() => close(model))
  const url = 'http://127.0.0.1:' + model.port + '/v1/messages'
  const first = await fetch(url, { method: 'POST', body })
  const firstText = await first.text()
  assert.match(firstText, /event: content_block_start[\s\S]*?"type":"tool_use"/)
  assert.match(firstText, /"name":"Bash"/)
  assert.match(firstText, /"command":"printf holi-fixture"/)
  assert.match(firstText, /"stop_reason":"tool_use"/)
  const invalid = await fetch(url, { method: 'POST', body: JSON.stringify({ model: 'fixture' }) })
  assert.equal(invalid.status, 404)
  const unrelated = await fetch(url, {
    method: 'POST',
    body: JSON.stringify({
      model: 'fixture',
      messages: [
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'other', content: 'ok' }] },
      ],
    }),
  })
  assert.match(await unrelated.text(), /"name":"Bash"/)
  const matching = await fetch(url, {
    method: 'POST',
    body: JSON.stringify({
      model: 'fixture',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'fixture_bash_1', content: 'holi-fixture' },
          ],
        },
      ],
    }),
  })
  const completed = await matching.text()
  assert.match(completed, /Fixture tool completed/)
  assert.match(completed, /message_stop/)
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

import assert from 'node:assert/strict'
import test from 'node:test'
import { startModelServer } from './claude-native-model.mjs'

test('model holds then closes a first valid stream and serves recovery', async (t) => {
  const model = await startModelServer({ holdFirstResponse: true })
  t.after(() => new Promise((resolve) => model.server.close(resolve)))
  const url = `http://127.0.0.1:${model.port}/v1/messages`
  const controller = new AbortController()
  const first = fetch(url, {
    method: 'POST',
    body: JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'hello' }] }),
    signal: controller.signal,
  })
  while (model.streams.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(model.streams[0].started, true)
  assert.equal(model.requestCount, 1)
  controller.abort()
  await first.catch(() => {})
  model.releaseHeldResponse()
  await fetch(url, {
    method: 'POST',
    body: JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'hello' }] }),
  })
  assert.equal(model.streams[1].completed, true)
})

test('default model response completes immediately and invalid routes fail', async (t) => {
  const model = await startModelServer()
  t.after(() => new Promise((resolve) => model.server.close(resolve)))
  const url = `http://127.0.0.1:${model.port}`
  assert.equal((await fetch(`${url}/probe`)).status, 404)
  assert.equal((await fetch(`${url}/v1/messages`, { method: 'POST', body: '{' })).status, 400)
  const response = await fetch(`${url}/v1/messages`, {
    method: 'POST',
    body: JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'hello' }] }),
  })
  assert.equal(response.status, 200)
  await response.text()
  assert.equal(model.streams[0].completed, true)
})

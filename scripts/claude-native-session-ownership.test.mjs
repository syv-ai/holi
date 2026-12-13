import assert from 'node:assert/strict'
import test from 'node:test'
import { createNativeSessionOwnership } from './claude-native-session-ownership.mjs'

test('native ownership requires exact displayed listing identity and live process binding', () => {
  const ownership = createNativeSessionOwnership()
  assert.deepEqual(
    ownership.observe({
      sessionId: 'session-a',
      listedSessionId: 'session-a',
      jobId: '1234abcd',
      processId: 42,
      displayed: true,
    }).currentSession,
    { sessionId: 'session-a', jobId: '1234abcd', processId: 42 },
  )
  assert.equal(
    ownership.observe({
      sessionId: 'session-b',
      listedSessionId: 'session-a',
      jobId: '1234abcd',
      processId: 42,
      displayed: true,
    }).currentSession,
    null,
  )
  assert.equal(
    ownership.observe({
      sessionId: 'session-a',
      listedSessionId: 'session-a',
      jobId: '1234abcd',
      processId: 42,
      displayed: false,
    }).currentSession,
    null,
  )
})

test('native ownership distinguishes checkpoints from closed and failed live ownership', () => {
  const ownership = createNativeSessionOwnership()
  const first = {
    sessionId: 'session-a',
    listedSessionId: 'session-a',
    jobId: '1234abcd',
    processId: 42,
    displayed: true,
  }
  ownership.observe(first)
  const second = {
    sessionId: 'session-b',
    listedSessionId: 'session-b',
    jobId: '8765abcd',
    processId: 43,
    displayed: true,
  }
  const navigated = ownership.observe(second)
  assert.equal(navigated.currentSession.sessionId, 'session-b')
  assert.deepEqual(
    navigated.checkpoints.map(({ sessionId }) => sessionId),
    ['session-a', 'session-b'],
  )
  assert.equal(ownership.close('session-b').currentSession, null)
  ownership.observe(first)
  assert.equal(ownership.navigationFailed().currentSession, null)
  ownership.observe(second)
  assert.equal(ownership.teardown().currentSession, null)
})

test('replaced and incomplete native observations fail closed without losing verified history', () => {
  const ownership = createNativeSessionOwnership()
  ownership.observe({
    sessionId: 'session-a',
    listedSessionId: 'session-a',
    jobId: '1234abcd',
    processId: 42,
    displayed: true,
  })
  const result = ownership.observe({
    sessionId: 'session-b',
    listedSessionId: 'session-b',
    jobId: 'invalid',
    processId: 0,
    displayed: true,
  })
  assert.equal(result.currentSession, null)
  assert.deepEqual(
    result.checkpoints.map(({ sessionId }) => sessionId),
    ['session-a'],
  )
})

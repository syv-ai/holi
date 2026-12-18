import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { installProductionNavigationDelay } from './production-navigation-delay.mjs'

function harness() {
  const handlers = new Map()
  const ipcMain = {
    handle(channel, listener) {
      if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`)
      handlers.set(channel, listener)
    },
  }
  const controller = installProductionNavigationDelay(ipcMain)
  ipcMain.handle('holi:trpc', async (event, op) => {
    if (!event.authorized) return { ok: false, code: 'UNAUTHORIZED', message: 'denied' }
    if (event.reject) throw new Error('native failure')
    if (op.path === 'cap.run' && op.input.name === 'agent.terminals')
      return { ok: true, data: [{ id: 'term-1' }] }
    if (op.path === 'cap.run' && op.input.name === 'agent.open')
      return { ok: true, data: { ok: true, terminalId: 'term-1' } }
    if (op.path === 'agent.reject') throw new Error('native failure')
    return { ok: true, data: 'unselected' }
  })
  return {
    controller,
    ipcMain,
    invoke: (...args) => handlers.get('holi:trpc')(...args),
    invokeChannel: (channel, ...args) => handlers.get(channel)(...args),
  }
}

const terminals = { remote: 'ada/notes', operation: 'agent.terminals' }
const attached = { remote: 'ada/notes', operation: 'agent.open', sessionId: 'session-1' }

test('holds only matching authorized results and releases the unchanged result', async () => {
  const { controller, invoke } = harness()
  const token = controller.arm(terminals)
  const held = controller.waitHeld(token)
  const event = { authorized: true }
  const operation = {
    path: 'cap.run',
    type: 'mutation',
    input: { remote: 'ada/notes', name: 'agent.terminals', paramsJson: '{}' },
  }
  let settled = false
  const delivery = invoke(event, operation).then((result) => {
    settled = true
    return result
  })
  const receipt = await held
  await setImmediate()
  assert.equal(settled, false)
  assert.deepEqual(receipt, { remote: 'ada/notes', operation: 'agent.terminals' })
  controller.release(token)
  assert.deepEqual(await delivery, { ok: true, data: [{ id: 'term-1' }] })
  await controller.close()
})

test('expired gates release the genuine result without replacing it with an error', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { controller, invoke } = harness()
  const token = controller.arm(terminals)
  const held = controller.waitHeld(token)
  const delivery = invoke(
    { authorized: true },
    {
      path: 'cap.run',
      type: 'mutation',
      input: { remote: 'ada/notes', name: 'agent.terminals', paramsJson: '{}' },
    },
  )
  await held
  t.mock.timers.runAll()
  try {
    assert.deepEqual(await delivery, { ok: true, data: [{ id: 'term-1' }] })
  } finally {
    await controller.close()
  }
})

test('preserves authorization denial and genuine handler rejection', async () => {
  const { controller, invoke } = harness()
  const denied = controller.arm(terminals)
  const deniedHeld = controller.waitHeld(denied)
  const denial = await invoke(
    { authorized: false },
    {
      path: 'cap.run',
      type: 'mutation',
      input: { remote: 'ada/notes', name: 'agent.terminals', paramsJson: '{}' },
    },
  )
  assert.deepEqual(denial, { ok: false, code: 'UNAUTHORIZED', message: 'denied' })
  await assert.rejects(deniedHeld)

  const rejected = controller.arm(terminals)
  const rejectedHeld = controller.waitHeld(rejected)
  await assert.rejects(
    invoke(
      { authorized: true, reject: true },
      {
        path: 'cap.run',
        type: 'mutation',
        input: { remote: 'ada/notes', name: 'agent.terminals', paramsJson: '{}' },
      },
    ),
    /native failure/,
  )
  await assert.rejects(rejectedHeld)
  await controller.close()
})

test('passes an unselected request while one selected result is held', async () => {
  const { controller, invoke } = harness()
  const token = controller.arm(terminals)
  const held = controller.waitHeld(token)
  const selected = invoke(
    { authorized: true },
    {
      path: 'cap.run',
      type: 'mutation',
      input: { remote: 'ada/notes', name: 'agent.terminals', paramsJson: '{}' },
    },
  )
  await held
  assert.deepEqual(
    await invoke(
      { authorized: true },
      {
        path: 'other.read',
        type: 'query',
        input: { remote: 'ada/notes' },
      },
    ),
    { ok: true, data: 'unselected' },
  )
  controller.release(token)
  await selected
  await controller.close()
})

test('holds a genuine attachment only for the selected returned terminal', async () => {
  const { controller, invoke } = harness()
  const token = controller.arm(attached)
  const held = controller.waitHeld(token)
  const delivery = invoke(
    { authorized: true },
    {
      path: 'cap.run',
      type: 'mutation',
      input: {
        remote: 'ada/notes',
        name: 'agent.open',
        paramsJson: JSON.stringify({ attach: 'session-1' }),
      },
    },
  )
  assert.deepEqual(await held, {
    remote: 'ada/notes',
    operation: 'agent.open',
    sessionId: 'session-1',
    terminalId: 'term-1',
  })
  controller.release(token)
  assert.deepEqual(await delivery, { ok: true, data: { ok: true, terminalId: 'term-1' } })
  await controller.close()
})

test('close releases armed gates before a later inventory request', async () => {
  const { controller, invoke } = harness()
  const token = controller.arm(terminals)
  const held = controller.waitHeld(token)
  await controller.close()
  await assert.rejects(held, /released before hold/u)
  assert.deepEqual(
    await invoke(
      { authorized: true },
      {
        path: 'cap.run',
        type: 'mutation',
        input: { remote: 'ada/notes', name: 'agent.terminals', paramsJson: '{}' },
      },
    ),
    { ok: true, data: [{ id: 'term-1' }] },
  )
})

test('close releases outstanding delivery and restores the registration method', async () => {
  const { controller, ipcMain, invoke, invokeChannel } = harness()
  const token = controller.arm(terminals)
  const held = controller.waitHeld(token)
  const delivery = invoke(
    { authorized: true },
    {
      path: 'cap.run',
      type: 'mutation',
      input: { remote: 'ada/notes', name: 'agent.terminals', paramsJson: '{}' },
    },
  )
  await held
  await controller.close()
  assert.deepEqual(await delivery, { ok: true, data: [{ id: 'term-1' }] })
  let registered = false
  ipcMain.handle('after-close', () => (registered = true))
  assert.equal(await invokeChannel('after-close'), true)
  assert.equal(registered, true)
})

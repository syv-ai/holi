import { A, rig } from './activation-fixture'

import { expect, it, vi } from 'vitest'
import { createQuitCoordinator } from '../../../main/quit-coordination'

it('permits a clean quit after a handled history presentation failure', async () => {
  const historyError = new Error('history recipient unavailable')
  const logError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { host, enter } = await rig(undefined, undefined, true, {
    context(ctx) {
      const emit = ctx.emit
      ctx.emit = (remote, name, payload, guard) => {
        if (name === 'history') throw historyError
        emit(remote, name, payload, guard)
      }
    },
  })
  await enter(A)
  await vi.waitFor(() => expect(logError).toHaveBeenCalledWith(expect.anything(), historyError))
  const recover = vi.fn(async () => {})
  const quit = createQuitCoordinator({
    confirm: async () => true,
    teardown: async () => {
      await host.stopAll()
      return true
    },
    recover,
  })

  await expect(quit.request()).resolves.toBe(true)
  expect(recover).not.toHaveBeenCalled()
})

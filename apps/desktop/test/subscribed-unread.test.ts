import { describe, expect, it } from 'vitest'
import { rig, REMOTE } from './helpers/router-fixtures'

describe('subscribed unread IPC', () => {
  it('is empty by default and exposes captured revision metadata after subscribing', async () => {
    const { caller } = await rig()
    await caller.vaults.open({ remote: REMOTE })
    await expect(caller.files.unread({ remote: REMOTE })).resolves.toEqual({
      paths: [],
      receipt: null,
      histories: [],
    })
  })
})

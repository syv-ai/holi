import assert from 'node:assert/strict'
import test from 'node:test'
import { startOwnedLinuxDesktop } from './production-app-linux-desktop.mjs'

test('requires explicit owned Linux desktop resources', async () => {
  await assert.rejects(startOwnedLinuxDesktop({}), /requires Linux|inputs are required/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { launchContainedProductionApp } from './contained-production-app.mjs'

test('refuses invalid ports before creating a production process', async () => {
  let started = false
  await assert.rejects(
    launchContainedProductionApp({
      executable: '/fixture/electron',
      appDir: '/fixture/app',
      requestedBridgePort: 0,
      rendererPort: 9222,
      ownedProcesses: {
        start() {
          started = true
        },
      },
    }),
    /invalid launch options/,
  )
  assert.equal(started, false)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOwnedProcesses } from './owned-processes.mjs'

test('owned process runs fail when captured output exceeds its configured limit', async () => {
  const owned = createOwnedProcesses()
  await assert.rejects(
    owned.run(process.execPath, ['-e', 'process.stdout.write("x".repeat(128))'], {
      outputLimit: 32,
      failOnOutputLimit: true,
      label: 'fixture',
    }),
    /output exceeded/,
  )
  assert.equal(owned.size, 0)
})

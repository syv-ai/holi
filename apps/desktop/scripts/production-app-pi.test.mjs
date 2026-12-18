import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { prepareProductionPi, stageProductionPi } from './production-app-pi.mjs'

test('Pi preparation requires a staged installation and refuses unprivate roots', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-pi-adapter-'))
  const root = join(parent, 'root')
  await mkdir(root, { mode: 0o700 })
  try {
    await assert.rejects(prepareProductionPi({ root, port: 0 }), /must be staged/)
    await chmod(parent, 0o755)
    await assert.rejects(
      stageProductionPi({ root: parent, run: async () => {} }),
      /owned private directory/,
    )
    assert.deepEqual(await readdir(root), [])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

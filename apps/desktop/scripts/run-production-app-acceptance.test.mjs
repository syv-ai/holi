import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { runProductionAppAcceptance } from './run-production-app-acceptance.mjs'

const roots = []
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), 'holi-production-acceptance-test-'))
  roots.push(root)
  return root
}

test('rejects invalid evidence arguments before filesystem changes', async () => {
  await assert.rejects(runProductionAppAcceptance({ evidence: 'relative/path' }), /absolute/)
})

test('refuses existing evidence directories without changing their files', async () => {
  const root = await temporaryRoot()
  const evidence = join(root, 'evidence')
  await mkdir(evidence)
  await writeFile(join(evidence, 'keep'), 'original')
  await assert.rejects(runProductionAppAcceptance({ evidence }), /exist/)
  assert.equal(await readFile(join(evidence, 'keep'), 'utf8'), 'original')
})

test('refuses evidence symlinks without changing their target', async () => {
  const root = await temporaryRoot()
  const evidence = join(root, 'evidence')
  const target = join(root, 'target')
  await mkdir(target)
  await writeFile(join(target, 'keep'), 'original')
  await symlink(target, evidence)
  await assert.rejects(runProductionAppAcceptance({ evidence }), /exist/)
  assert.equal(await readFile(join(target, 'keep'), 'utf8'), 'original')
})

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { runProductionAppAcceptance } from './run-production-app-acceptance.mjs'

const roots = []
const execute = promisify(execFile)

for (const scenario of ['codex-inbox-resume', 'pi-inbox-resume']) {
  test(`${scenario} is accepted through the public CLI without launching on existing evidence`, async () => {
    const root = await temporaryRoot()
    await writeFile(join(root, 'keep'), 'owned test evidence')
    await assert.rejects(
      execute(process.execPath, [
        new URL('./run-production-app-acceptance.mjs', import.meta.url).pathname,
        '--scenario',
        scenario,
        '--evidence',
        root,
      ]),
      (error) => error.code === 1,
    )
    assert.deepEqual(await readdir(root), ['keep'])
    assert.equal(await readFile(join(root, 'keep'), 'utf8'), 'owned test evidence')
  })
}
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), 'holi-production-acceptance-test-'))
  roots.push(root)
  return root
}

test('rejects invalid acceptance arguments before filesystem changes', async () => {
  await assert.rejects(runProductionAppAcceptance({ evidence: 'relative/path' }), /absolute/)
  await assert.rejects(
    runProductionAppAcceptance({ evidence: '/tmp/not-created', cancelWhenNativeReady: true }),
    /live native cancellation requires a native inbox scenario/,
  )
  await assert.rejects(
    runProductionAppAcceptance({ evidence: '/tmp/not-created', scenario: 'unknown' }),
    /unknown production scenario/,
  )
  await assert.rejects(
    runProductionAppAcceptance({ evidence: '/tmp/not-created', bannerTarget: 'ended-codex' }),
    /requires codex-banner scenario/,
  )
  await assert.rejects(
    runProductionAppAcceptance({
      evidence: '/tmp/not-created',
      scenario: 'codex-banner',
      bannerTarget: 'unknown',
    }),
    /unknown banner target/,
  )
})

for (const cancelWhenNativeReady of [false, true]) {
  test(
    `recognizes Claude banner${cancelWhenNativeReady ? ' cancellation' : ''} without starting acceptance`,
    { skip: process.platform !== 'linux' },
    async () => {
      const root = await temporaryRoot()
      const evidence = join(root, 'evidence')
      const controller = new AbortController()
      const reason = new Error('cancel before worker start')
      controller.abort(reason)
      await assert.rejects(
        runProductionAppAcceptance({
          evidence,
          scenario: 'claude-banner',
          cancelWhenNativeReady,
          signal: controller.signal,
        }),
        (error) => error === reason,
      )
      await assert.rejects(access(evidence), { code: 'ENOENT' })
    },
  )
}

for (const cancelWhenNativeReady of [false, true]) {
  test(
    `rejects Claude banner${cancelWhenNativeReady ? ' cancellation' : ''} off Linux before creating evidence`,
    { skip: process.platform === 'linux' },
    async () => {
      const root = await temporaryRoot()
      const evidence = join(root, 'evidence')
      await assert.rejects(
        runProductionAppAcceptance({ evidence, scenario: 'claude-banner', cancelWhenNativeReady }),
        /requires Linux PID namespace and process identity proof/,
      )
      await assert.rejects(access(evidence), { code: 'ENOENT' })
    },
  )
}

test(
  'refuses ended Codex banners on unsupported platforms before creating evidence',
  { skip: process.platform === 'linux' },
  async () => {
    const root = await temporaryRoot()
    const evidence = join(root, 'evidence')
    await assert.rejects(
      runProductionAppAcceptance({
        evidence,
        scenario: 'codex-banner',
        bannerTarget: 'ended-codex',
      }),
      /requires Linux PID namespace and process identity proof/,
    )
    await assert.rejects(access(evidence), { code: 'ENOENT' })
  },
)

test(
  'recognizes Codex banner cancellation as a Linux-contained native scenario',
  { skip: process.platform === 'linux' },
  async () => {
    await assert.rejects(
      runProductionAppAcceptance({
        evidence: '/tmp/not-created',
        scenario: 'codex-banner',
        cancelWhenNativeReady: true,
      }),
      /requires Linux PID namespace and process identity proof/,
    )
  },
)

test(
  'rejects the Linux desktop probe on other platforms before creating evidence',
  { skip: process.platform === 'linux' },
  async () => {
    const root = await temporaryRoot()
    await assert.rejects(
      runProductionAppAcceptance({
        evidence: join(root, 'evidence'),
        scenario: 'desktop-bootstrap',
      }),
      /requires Linux/,
    )
    assert.deepEqual(await readdir(root), [])
  },
)

test(
  'recognizes Pi banner activation and cancellation as a Linux-contained native scenario',
  { skip: process.platform === 'linux' },
  async () => {
    const root = await temporaryRoot()
    const evidence = join(root, 'evidence')
    await assert.rejects(
      runProductionAppAcceptance({ evidence, scenario: 'pi-banner', cancelWhenNativeReady: true }),
      /requires Linux PID namespace and process identity proof/,
    )
    assert.deepEqual(await readdir(root), [])
  },
)

for (const cancelWhenNativeReady of [false, true]) {
  test(
    `recognizes Claude inbox${cancelWhenNativeReady ? ' cancellation' : ''} without starting acceptance`,
    { skip: process.platform !== 'linux' },
    async () => {
      const root = await temporaryRoot()
      const evidence = join(root, 'evidence')
      const controller = new AbortController()
      const reason = new Error('cancel before worker start')
      controller.abort(reason)
      await assert.rejects(
        runProductionAppAcceptance({
          evidence,
          scenario: 'claude-inbox',
          cancelWhenNativeReady,
          signal: controller.signal,
        }),
        (error) => error === reason,
      )
      await assert.rejects(access(evidence), { code: 'ENOENT' })
    },
  )
}

test(
  'rejects Claude inbox and cancellation on other platforms before creating evidence',
  { skip: process.platform === 'linux' },
  async () => {
    const root = await temporaryRoot()
    for (const cancelWhenNativeReady of [false, true]) {
      const evidence = join(root, `evidence-${cancelWhenNativeReady}`)
      await assert.rejects(
        runProductionAppAcceptance({ evidence, scenario: 'claude-inbox', cancelWhenNativeReady }),
        /requires Linux PID namespace and process identity proof/,
      )
      await assert.rejects(access(evidence), { code: 'ENOENT' })
    }
  },
)

test(
  'recognizes completed-resume scenarios as Linux-contained native scenarios',
  { skip: process.platform === 'linux' },
  async () => {
    for (const scenario of ['codex-inbox-resume', 'pi-inbox-resume']) {
      await assert.rejects(
        runProductionAppAcceptance({ evidence: '/tmp/not-created', scenario }),
        /requires Linux PID namespace and process identity proof/,
      )
    }
  },
)

test(
  'recognizes Pi inbox as a Linux-contained native scenario',
  { skip: process.platform === 'linux' },
  async () => {
    await assert.rejects(
      runProductionAppAcceptance({ evidence: '/tmp/not-created', scenario: 'pi-inbox' }),
      /requires Linux PID namespace and process identity proof/,
    )
  },
)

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

test('an already aborted parent creates no evidence and preserves existing evidence', async () => {
  const root = await temporaryRoot()
  const evidence = join(root, 'evidence')
  const controller = new AbortController()
  const reason = new Error('cancelled before acceptance')
  controller.abort(reason)
  await assert.rejects(
    runProductionAppAcceptance({ evidence, signal: controller.signal }),
    (error) => error === reason,
  )
  await assert.rejects(access(evidence), { code: 'ENOENT' })
  await mkdir(evidence)
  await writeFile(join(evidence, 'receipt.json'), 'original evidence')
  await assert.rejects(
    runProductionAppAcceptance({ evidence, signal: controller.signal }),
    (error) => error === reason,
  )
  assert.deepEqual(await readdir(evidence), ['receipt.json'])
  assert.equal(await readFile(join(evidence, 'receipt.json'), 'utf8'), 'original evidence')
})

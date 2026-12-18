import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'vitest'
import { runCommand } from '../scripts/host-checks.mjs'
import {
  createPhaseReceipts,
  phaseOutcomeForError,
  validateManagedCheckpoint,
} from '../scripts/ios-phase-receipts.mjs'

const directories = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

async function receiptDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'holi-ios-phases-'))
  directories.push(directory)
  return directory
}

test('phase receipts retain completed durations and the latest started phase', async () => {
  const directory = await receiptDirectory()
  let now = 100
  const receipts = createPhaseReceipts({ artifacts: directory, runId: 'run-1', now: () => now })

  await receipts.start('toolchain-setup')
  now = 125
  await receipts.finish()
  now = 130
  await receipts.start('native-build')

  const receipt = JSON.parse(await readFile(join(directory, 'phase-receipts.json'), 'utf8'))
  assert.equal(receipt.runId, 'run-1')
  assert.deepEqual(receipt.phases, [
    {
      name: 'toolchain-setup',
      status: 'completed',
      startedAt: 100,
      finishedAt: 125,
      durationMs: 25,
    },
    { name: 'native-build', status: 'started', startedAt: 130 },
  ])
})

test('overlapping phases keep their own completion and failure outcomes', async () => {
  const directory = await receiptDirectory()
  let now = 100
  const receipts = createPhaseReceipts({
    artifacts: directory,
    runId: 'run-overlap',
    now: () => now,
  })
  let releaseBuild
  const buildGate = new Promise((resolve) => {
    releaseBuild = resolve
  })

  const build = receipts.measure('native-build', async () => buildGate)
  const boot = receipts.measure('simulator-boot', async () => {
    now = 125
    throw new Error('boot failed')
  })
  await assert.rejects(boot, /boot failed/)
  now = 140
  releaseBuild('built')
  assert.equal(await build, 'built')

  const receipt = JSON.parse(await readFile(join(directory, 'phase-receipts.json'), 'utf8'))
  assert.deepEqual(
    receipt.phases.map(({ name, status, startedAt, finishedAt }) => ({
      name,
      status,
      startedAt,
      finishedAt,
    })),
    [
      { name: 'native-build', status: 'completed', startedAt: 100, finishedAt: 140 },
      { name: 'simulator-boot', status: 'failed', startedAt: 100, finishedAt: 125 },
    ],
  )
})

test('phase receipts resume persistence after a failed artifact write', async () => {
  const directory = await receiptDirectory()
  const artifacts = join(directory, 'missing')
  const receipts = createPhaseReceipts({ artifacts, runId: 'run-recovery' })

  await assert.rejects(receipts.start('native-build'))
  await mkdir(artifacts)
  await receipts.failActive()
  await receipts.start('cleanup')
  await receipts.finish()

  const receipt = JSON.parse(await readFile(join(artifacts, 'phase-receipts.json'), 'utf8'))
  assert.deepEqual(
    receipt.phases.map(({ name, status }) => ({ name, status })),
    [
      { name: 'native-build', status: 'failed' },
      { name: 'cleanup', status: 'completed' },
    ],
  )
})

test('nonzero command output mentioning timeout remains a failed phase', async () => {
  const directory = await receiptDirectory()
  const receipts = createPhaseReceipts({ artifacts: directory, runId: 'run-command-failure' })
  await receipts.start('app-verification')
  await assert.rejects(
    runCommand(process.execPath, ['-e', "console.log('timeout'); process.exit(1)"]).catch(
      async (error) => {
        await receipts.failActive(phaseOutcomeForError(error))
        throw error
      },
    ),
    { exitCode: 1, timedOut: false },
  )

  const receipt = JSON.parse(await readFile(join(directory, 'phase-receipts.json'), 'utf8'))
  assert.equal(receipt.phases[0].status, 'failed')
})

test('phase receipts preserve timeout and interruption outcomes without error details', async () => {
  const directory = await receiptDirectory()
  let now = 200
  const receipts = createPhaseReceipts({ artifacts: directory, runId: 'run-2', now: () => now })

  await receipts.start('native-build')
  now = 240
  const timeoutError = Object.assign(new Error('private command and secret'), { timedOut: true })
  await receipts.failActive(phaseOutcomeForError(timeoutError))
  await receipts.start('simulator-boot')
  now = 250
  await receipts.failActive(phaseOutcomeForError(timeoutError, true))
  await receipts.start('app-verification')
  now = 260
  await receipts.finish({ outcome: 'failed' })

  const receipt = JSON.parse(await readFile(join(directory, 'phase-receipts.json'), 'utf8'))
  assert.deepEqual(receipt.phases, [
    { name: 'native-build', status: 'timed-out', startedAt: 200, finishedAt: 240, durationMs: 40 },
    {
      name: 'simulator-boot',
      status: 'interrupted',
      startedAt: 240,
      finishedAt: 250,
      durationMs: 10,
    },
    { name: 'app-verification', status: 'failed', startedAt: 250, finishedAt: 260, durationMs: 10 },
  ])
  assert.equal(JSON.stringify(receipt).includes('private command'), false)
})

test('only a current held checkpoint from the owned merge and app generation authorizes interruption', () => {
  const identity = {
    runId: 'owned-run',
    caseId: 'recover-completion',
    pid: 1234,
    generation: 3,
    action: 'reopen',
    root: '/fixture/checkout',
    mergeId: 'owned-merge',
    acknowledgmentId: 'owned-ack',
    phase: 'merge-completion-recovering',
  }
  const expected = { ...identity, startedAt: 300 }
  const marker = {
    ...identity,
    path: '',
    held: true,
    occurrence: 1,
    observedAt: 400,
    holdDeadline: 30_400,
  }
  assert.equal(validateManagedCheckpoint(marker, expected, 500), marker)
  for (const change of [
    { runId: 'other-run' },
    { caseId: 'other-request' },
    { pid: 4321 },
    { generation: 2 },
    { root: '/other/checkout' },
    { mergeId: 'other-merge' },
    { acknowledgmentId: 'stale-ack' },
    { observedAt: 200 },
    { holdDeadline: 499 },
    { held: false },
    { phase: 'commit-ref-published' },
  ])
    assert.throws(() => validateManagedCheckpoint({ ...marker, ...change }, expected, 500))
})

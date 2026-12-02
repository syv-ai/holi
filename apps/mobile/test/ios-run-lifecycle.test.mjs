import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { runCommand } from '../scripts/host-checks.mjs'
import { bootSimulator } from '../scripts/simulator-boot.mjs'
import { runIOSLifecycle } from '../scripts/ios-run-lifecycle.mjs'
import { runManagedIOSScenarios, stopManagedIOSProcess } from '../scripts/managed-ios-scenarios.mjs'

const readyChild = async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  await once(child, 'spawn')
  return child
}
const reap = async (child) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGKILL')
  await exited
}
const persist = (receipts) => async (receipt) => receipts.push(receipt)

test('termination confirms an owned process that exits after the drain deadline', async () => {
  const child = await readyChild()
  const sentinel = await readyChild()
  try {
    await stopManagedIOSProcess({
      pid: child.pid,
      deadline: Date.now() + 5_000,
      terminate: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5_100))
        await reap(child)
      },
    })
    assert.ok(child.exitCode !== null || child.signalCode !== null)
    assert.equal(sentinel.exitCode, null)
  } finally {
    await Promise.all([reap(child), reap(sentinel)])
  }
}, 15_000)

test('termination still rejects an owned process that remains alive after the deadline', async () => {
  const child = await readyChild()
  const sentinel = await readyChild()
  try {
    await assert.rejects(
      stopManagedIOSProcess({
        pid: child.pid,
        deadline: Date.now() + 5_000,
        terminate: async () => new Promise((resolve) => setTimeout(resolve, 5_100)),
      }),
      /Owned managed app did not drain before the cleanup budget/,
    )
    assert.equal(child.exitCode, null)
    assert.equal(sentinel.exitCode, null)
  } finally {
    await Promise.all([reap(child), reap(sentinel)])
  }
}, 15_000)

test('work deadline permits independent bounded cleanup and records the real child closure', async () => {
  const children = []
  const receipts = []
  const child = await readyChild()
  children.push(child)
  try {
    await assert.rejects(
      runIOSLifecycle(
        {
          workBudgetMs: 100,
          finalizationBudgetMs: 500,
          writeReceipt: persist(receipts),
        },
        async ({ command, addResource }) => {
          addResource('owned-child', async () => reap(child))
          await command(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { killGrace: 20 })
        },
      ),
      (error) => error.timedOut === true,
    )
    assert.ok(child.exitCode !== null || child.signalCode !== null)
    assert.equal(receipts[0].primaryOutcome, 'timed-out')
    assert.equal(receipts[0].cleanupOutcome, 'completed')
  } finally {
    await Promise.all(children.map(reap))
  }
})

test('external interruption and an assertion remain primary while cleanup proceeds', async () => {
  const controller = new AbortController()
  const receipts = []
  let secondAttempted = false
  const interruption = new Error('operator interrupted')
  controller.abort(interruption)
  await assert.rejects(
    runIOSLifecycle(
      { signal: controller.signal, writeReceipt: persist(receipts) },
      async ({ signal }) => {
        await new Promise((resolve, reject) => {
          if (signal.aborted) reject(signal.reason)
          else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      },
    ),
    (error) => error === interruption,
  )
  assert.equal(receipts[0].primaryOutcome, 'interrupted')

  const assertion = new Error('assertion failed')
  const receipt = []
  await assert.rejects(
    runIOSLifecycle(
      {
        finalizationBudgetMs: 200,
        writeReceipt: persist(receipt),
        finalize: async ({ cleanup }) => {
          await cleanup('first', async () => {
            throw new Error('cleanup failed')
          })
          await cleanup('second', async () => {
            secondAttempted = true
          })
        },
      },
      async () => {
        throw assertion
      },
    ),
    (error) => error === assertion,
  )
  assert.equal(secondAttempted, true)
  assert.equal(receipt[0].primaryOutcome, 'failed')
  assert.equal(receipt[0].resources[1].status, 'confirmed')
})

test('lifecycle boot failure still runs bounded diagnostic commands independently', async () => {
  const base = await mkdtemp(join(tmpdir(), 'holi-ios-boot-lifecycle-'))
  const artifacts = join(base, 'artifacts')
  const receipts = []
  await import('node:fs/promises').then(({ mkdir }) => mkdir(artifacts))
  try {
    await assert.rejects(
      runIOSLifecycle(
        { finalizationBudgetMs: 2_000, writeReceipt: persist(receipts) },
        async ({ command, signal }) =>
          bootSimulator({
            simulator: '11111111-1111-4111-8111-111111111111',
            artifacts,
            runId: 'lifecycle-boot',
            command: async (exe, args, options) => {
              if (args[1] === 'boot') throw Object.assign(new Error('boot failed'), { exitCode: 7 })
              return command(exe, args, options)
            },
            diagnosticCommand: (_exe, _args, options) => {
              assert.equal(options.signal?.aborted, false)
              return runCommand(
                process.execPath,
                ['-e', 'process.stdout.write("diagnostic")'],
                options,
              )
            },
            signal,
          }),
      ),
      /boot failed/,
    )
    const diagnostics = (await readFile(join(artifacts, 'boot-host-diagnostics.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse)
    assert.ok(
      diagnostics.some((entry) => entry.event === 'command-finished' && entry.status === 'ok'),
    )
    assert.equal(diagnostics.at(-1).event, 'finished')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('naturally completed drain-tracked work keeps its success artifact', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ios-drain-success-'))
  const artifacts = join(base, 'artifacts')
  const receipts = []
  await mkdir(artifacts)
  const artifact = join(artifacts, 'acceptance.json')
  await writeFile(artifact, '{}')
  try {
    const result = await runIOSLifecycle(
      { artifacts, writeReceipt: persist(receipts) },
      ({ command }) =>
        command(process.execPath, ['-e', 'process.stdout.write("built")'], {
          drainProcessGroup: true,
        }),
    )
    assert.equal(result, 'built')
    assert.equal(receipts[0].cleanupOutcome, 'completed')
    assert.equal(receipts[0].resources[0].status, 'confirmed')
    assert.equal(await readFile(artifact, 'utf8'), '{}')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === 'win32')(
  'unconfirmed forced work-command drain preserves failure and withholds success artifacts',
  async () => {
    const base = await mkdtemp(join(tmpdir(), 'ios-drain-timeout-'))
    const artifacts = join(base, 'artifacts')
    const receipts = []
    const sentinel = await readyChild()
    const processTree = [
      'const { spawn } = require("node:child_process")',
      'spawn(process.execPath, ["-e", "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 1000)"], { stdio: "inherit" })',
      'process.on("SIGTERM", () => process.exit(0))',
      'setInterval(() => {}, 1000)',
    ].join('; ')
    await mkdir(artifacts)
    for (const name of ['acceptance.json', 'managed-proof.json'])
      await writeFile(join(artifacts, name), '{}')
    try {
      await assert.rejects(
        runIOSLifecycle(
          { artifacts, finalizationBudgetMs: 2_000, writeReceipt: persist(receipts) },
          ({ command }) =>
            command(process.execPath, ['-e', processTree], {
              timeout: 100,
              killGrace: 20,
              drainProcessGroup: true,
            }),
        ),
        (error) => error.timedOut === true && error.drainUnconfirmed === true,
      )
      assert.equal(receipts[0].primaryOutcome, 'timed-out')
      assert.equal(receipts[0].cleanupOutcome, 'incomplete')
      assert.equal(receipts[0].resources[0].status, 'unconfirmed')
      for (const name of ['acceptance.json', 'managed-proof.json'])
        await assert.rejects(readFile(join(artifacts, name)))
      assert.equal(sentinel.exitCode, null)
      assert.equal(sentinel.signalCode, null)
    } finally {
      await reap(sentinel)
      await rm(base, { recursive: true, force: true })
    }
  },
)

test('stalled cleanup is unconfirmed and receipt persistence failure fails invocation', async () => {
  const receipts = []
  const started = Date.now()
  await assert.rejects(
    runIOSLifecycle(
      {
        finalizationBudgetMs: 120,
        writeReceipt: persist(receipts),
        finalize: async ({ cleanup }) =>
          cleanup('stalled-resource', async () => new Promise(() => {})),
      },
      async () => {
        throw new Error('early assertion')
      },
    ),
    /early assertion/,
  )
  assert.ok(Date.now() - started < 1_000)
  assert.equal(receipts[0].cleanupOutcome, 'incomplete')
  assert.equal(receipts[0].resources[0].status, 'unconfirmed')

  const rejectedReceipts = []
  const timedOutRejection = Object.assign(new Error('child command timed out'), {
    timedOut: true,
  })
  await assert.rejects(
    runIOSLifecycle(
      {
        finalizationBudgetMs: 120,
        writeReceipt: persist(rejectedReceipts),
        finalize: async ({ cleanup }) =>
          cleanup('rejected-resource', async () => {
            throw timedOutRejection
          }),
      },
      async () => {
        throw new Error('early assertion')
      },
    ),
    /early assertion/,
  )
  assert.equal(rejectedReceipts[0].resources[0].status, 'failed')

  await assert.rejects(
    runIOSLifecycle(
      {
        writeReceipt: async () => {
          throw new Error('receipt disk failure')
        },
      },
      async () => 'otherwise successful',
    ),
    /receipt disk failure/,
  )
})

// A host adapter models simctl's launch/terminate contract. The launched
// process and the unrelated sentinel are real disposable Node children.
test('cancellation drains its launched app and preserves the whole-run failure', async () => {
  const base = await mkdtemp(join(tmpdir(), 'holi-ios-cancel-'))
  const artifacts = join(base, 'artifacts')
  const container = join(base, 'container')
  await import('node:fs/promises').then(({ mkdir }) => mkdir(artifacts))
  await import('node:fs/promises').then(({ mkdir }) =>
    mkdir(join(container, 'Documents'), { recursive: true }),
  )
  const controller = new AbortController()
  const children = new Set()
  const sentinel = await readyChild()
  children.add(sentinel)
  let launched
  const command = async (_file, args, options = {}) => {
    if (controller.signal.aborted && !Object.hasOwn(options, 'signal'))
      throw controller.signal.reason
    if (args[1] === 'keychain') return ''
    if (args[1] === 'launch') {
      launched = await readyChild()
      children.add(launched)
      controller.abort(new Error('cancel managed run'))
      return `ai.syv.holi.compatibility: ${launched.pid}`
    }
    if (args[1] === 'terminate') {
      await reap(launched)
      return ''
    }
    throw new Error(`Unexpected simulator command: ${args.join(' ')}`)
  }
  try {
    await assert.rejects(
      runManagedIOSScenarios({
        simulator: 'disposable-simulator',
        container,
        bundleId: 'ai.syv.holi.compatibility',
        artifacts,
        runId: 'cancellation-fixture',
        command,
        cleanupCommand: (file, args, options = {}) =>
          command(file, args, { ...options, signal: undefined }),
        signal: controller.signal,
      }),
      /cancel managed run/,
    )
    assert.ok(launched && (launched.exitCode !== null || launched.signalCode !== null))
    assert.equal(sentinel.exitCode, null)
    const failure = JSON.parse(await readFile(join(artifacts, 'managed-failure.json'), 'utf8'))
    assert.equal(failure.error.message, 'Error: cancel managed run')
    assert.equal(
      JSON.parse(await readFile(join(artifacts, 'managed-cleanup.json'), 'utf8')).resources[0]
        .status,
      'confirmed',
    )
  } finally {
    await Promise.all([...children].map(reap))
    await rm(base, { recursive: true, force: true })
  }
})

test('work deadline keeps its outcome while independent cleanup drains the owned child', async () => {
  const base = await mkdtemp(join(tmpdir(), 'holi-ios-deadline-'))
  const { mkdir } = await import('node:fs/promises')
  const artifacts = join(base, 'artifacts')
  const container = join(base, 'container')
  await mkdir(artifacts)
  await mkdir(join(container, 'Documents'), { recursive: true })
  const deadline = Object.assign(new Error('work deadline expired'), { timedOut: true })
  const controller = new AbortController()
  const children = new Set()
  const sentinel = await readyChild()
  children.add(sentinel)
  let launched
  const command = async (_file, args) => {
    if (args[1] === 'keychain') return ''
    if (args[1] === 'launch') {
      launched = await readyChild()
      children.add(launched)
      controller.abort(deadline)
      return `ai.syv.holi.compatibility: ${launched.pid}`
    }
    throw deadline
  }
  try {
    await assert.rejects(
      runManagedIOSScenarios({
        simulator: 'disposable-simulator',
        container,
        bundleId: 'ai.syv.holi.compatibility',
        artifacts,
        runId: 'deadline-fixture',
        command,
        cleanupCommand: async (_file, args) => {
          assert.deepEqual(args.slice(1, 2), ['terminate'])
          await reap(launched)
          return ''
        },
        signal: controller.signal,
      }),
      (error) => error === deadline,
    )
    assert.ok(launched && (launched.exitCode !== null || launched.signalCode !== null))
    assert.equal(sentinel.exitCode, null)
    assert.equal(
      JSON.parse(await readFile(join(artifacts, 'managed-cleanup.json'), 'utf8')).resources[0]
        .status,
      'confirmed',
    )
  } finally {
    await Promise.all([...children].map(reap))
    await rm(base, { recursive: true, force: true })
  }
})

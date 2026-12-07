import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { runProductionAppAcceptance } from './run-production-app-acceptance.mjs'

const native = process.platform !== 'linux' && 'requires Linux namespaces and Landlock'

test(
  'cancelling a running Linux application drains its namespace and temporary profile',
  { skip: native, timeout: 180000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'holi-linux-cancel-test-'))
    const temporary = join(root, 'temporary')
    const evidence = join(root, 'evidence')
    await mkdir(temporary)
    const previous = process.env.TMPDIR
    process.env.TMPDIR = temporary
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, t.signal])
    const operation = runProductionAppAcceptance({ evidence, signal, timeoutMs: 150000 })
    operation.catch(() => {})
    try {
      const proof = async () => {
        for (;;) {
          signal.throwIfAborted()
          try {
            await access(join(evidence, 'containment-bootstrap.json'))
            return
          } catch (error) {
            if (error.code !== 'ENOENT') throw error
          }
          await sleep(100, undefined, { signal })
        }
      }
      await Promise.race([
        proof(),
        operation.then(() => {
          throw new Error('acceptance completed before cancellation')
        }),
      ])
      controller.abort(new Error('cancel after positive startup proof'))
      await assert.rejects(operation)
      const receipt = JSON.parse(await readFile(join(evidence, 'receipt.json'), 'utf8'))
      assert.equal(receipt.status, 'failed')
      assert.equal(receipt.workerCleanup.confirmed, true)
      assert.equal(receipt.workerCleanup.runtimeRemoved, true)
      assert.deepEqual(receipt.workerCleanup.remainingPids, [])
      assert.deepEqual(await readdir(temporary), [])
    } finally {
      controller.abort(new Error('test cleanup'))
      await operation.catch(() => {})
      if (previous === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previous
      const finalReceipt = await readFile(join(evidence, 'receipt.json'), 'utf8').then(
        JSON.parse,
        () => null,
      )
      if (!finalReceipt?.workerCleanup?.confirmed)
        throw new Error(
          'test resources retained because namespace drainage is unconfirmed: ' + root,
        )
      await rm(root, { recursive: true, force: false })
    }
  },
)

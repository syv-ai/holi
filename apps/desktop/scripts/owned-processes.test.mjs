import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'
import { createOwnedProcesses } from './owned-processes.mjs'

test('owned runs return stdout and stderr separately alongside combined output', async () => {
  const owned = createOwnedProcesses()
  try {
    const result = await owned.run(process.execPath, [
      '-e',
      'process.stderr.write("diagnostic\\n"); process.stdout.write("result\\n")',
    ])
    assert.equal(result.stdout, 'result\n')
    assert.equal(result.stderr, 'diagnostic\n')
    assert.deepEqual(result.output.trim().split('\n').sort(), ['diagnostic', 'result'])
    assert.equal(result.truncated, false)
    assert.equal(owned.size, 0)
  } finally {
    await owned.stopAll()
  }
})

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

test(
  'stop has a bounded drain failure and retains ownership when an escaped descendant holds pipes',
  {
    skip: process.platform === 'win32',
    timeout: 10000,
  },
  async () => {
    const owned = createOwnedProcesses()
    const sentinel = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    })
    const sentinelExit = once(sentinel, 'exit')
    let grandchildPid
    try {
      await once(sentinel, 'spawn')
      const record = owned.start(process.execPath, [
        '-e',
        `
      const { spawn } = require('node:child_process')
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        detached: true,
        stdio: ['ignore', process.stdout, process.stderr],
      })
      child.once('spawn', () => {
        process.stdout.write(String(child.pid) + '\\n', () => process.exit(0))
      })
      child.unref()
    `,
      ])
      const leaderExit = once(record.child, 'exit')
      grandchildPid = await new Promise((resolve, reject) => {
        let output = ''
        const timer = setTimeout(() => reject(new Error('descendant pid not received')), 3000)
        record.child.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
        record.child.stdout.on('data', (data) => {
          output += data
          if (!output.includes('\n')) return
          clearTimeout(timer)
          resolve(Number(output.trim()))
        })
      })
      assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0)
      assert.deepEqual(await leaderExit, [0, null])
      const started = performance.now()
      await assert.rejects(owned.stop(record, 100, 100, 100))
      assert.ok(performance.now() - started < 1500)
      assert.equal(owned.size, 1)
      assert.deepEqual(owned.remainingPids, [record.child.pid])
      process.kill(grandchildPid, 0)
      process.kill(sentinel.pid, 0)
      assert.equal(sentinel.exitCode, null)
    } finally {
      if (Number.isInteger(grandchildPid) && grandchildPid > 0) {
        try {
          process.kill(grandchildPid, 'SIGKILL')
        } catch (error) {
          if (error.code !== 'ESRCH') throw error
        }
      }
      try {
        await owned.stopAll(100, 100)
        assert.equal(owned.size, 0)
        process.kill(sentinel.pid, 0)
      } finally {
        sentinel.kill('SIGKILL')
        await sentinelExit
      }
    }
  },
)

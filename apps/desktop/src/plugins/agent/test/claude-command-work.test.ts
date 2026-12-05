import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { expect, test } from 'vitest'
import {
  assertNoProfileProcesses,
  drainCommandWork,
  trackCommandWork,
} from './fixtures/claude-command-work'

test.skipIf(process.platform !== 'darwin')(
  'profile census detects an isolated path in a child environment and splits rows',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-census-'))
    let child: ReturnType<typeof spawn> | undefined
    try {
      child = spawn(
        process.execPath,
        ['-e', 'process.stdout.write("ready"); setInterval(() => {}, 1000)'],
        {
          env: { ...process.env, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'config') },
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      )
      await once(child.stdout!, 'data')
      const census = execFileSync('/bin/ps', ['-Eww', '-axo', 'pid=,command='], {
        encoding: 'utf8',
      })
      expect(() => assertNoProfileProcesses(census, [root])).toThrow('isolated Claude profile')
      expect(() => assertNoProfileProcesses('pid= 1\n', [root])).not.toThrow()
    } finally {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill('SIGTERM')
        await exited
      }
      await rm(root, { recursive: true, force: true })
    }
  },
)

test('command drain waits through cancellation and delayed callback completion', async () => {
  const work = new Set<Promise<void>>()
  let callback!: (error?: Error) => void
  trackCommandWork(
    work,
    (done) => {
      callback = done
    },
    () => {},
  )
  let drained = false
  const draining = drainCommandWork(work).then(() => {
    drained = true
  })
  await Promise.resolve()
  expect(drained).toBe(false)
  callback(new Error('aborted'))
  await draining
  expect(drained).toBe(true)
  expect(work.size).toBe(0)
})

test('synchronous command failure releases drain waiters', async () => {
  const work = new Set<Promise<void>>()
  expect(() =>
    trackCommandWork(
      work,
      () => {
        throw new Error('spawn failed')
      },
      () => {},
    ),
  ).toThrow('spawn failed')
  await drainCommandWork(work)
  expect(work.size).toBe(0)
})

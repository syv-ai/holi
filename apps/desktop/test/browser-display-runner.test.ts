import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'

test.skipIf(process.platform === 'win32')(
  'cancelling the display build drains owned processes before removing its runtime',
  async () => {
    const evidence = await mkdtemp(join(tmpdir(), 'holi-display-runner-test-'))
    const child = spawn(
      process.execPath,
      [resolve('scripts/run-browser-display-smoke.mjs'), evidence],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let output = ''
    let signalled = false
    let repeat: ReturnType<typeof setTimeout> | undefined
    const owned = new Set<number>()
    const exited = new Promise<number | null>((resolveExit, reject) => {
      child.once('error', reject)
      child.once('close', resolveExit)
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    child.stdout.on('data', (chunk) => {
      output += chunk
      for (const match of output.matchAll(/browser display owned processes: (\[[^\n]*\])/g)) {
        for (const pid of JSON.parse(match[1]!) as number[]) owned.add(pid)
      }
      if (!signalled && owned.size) {
        signalled = true
        child.kill('SIGTERM')
        repeat = setTimeout(() => child.kill('SIGTERM'), 10)
      }
    })
    const timeout = setTimeout(() => child.kill('SIGKILL'), 15000)
    try {
      expect(await exited, output).not.toBe(0)
      expect(signalled, output).toBe(true)
      const receipt = JSON.parse(await readFile(join(evidence, 'cleanup.json'), 'utf8'))
      expect(receipt).toMatchObject({
        runtimeRemoved: true,
        ownedAppRemoved: true,
        cancellationSignal: 'SIGTERM',
        failures: [],
        remainingPids: [],
      })
      await expect(stat(receipt.root)).rejects.toMatchObject({ code: 'ENOENT' })
      for (const pid of owned) expect(() => process.kill(-pid, 0)).toThrow()
    } finally {
      clearTimeout(timeout)
      clearTimeout(repeat)
      child.kill('SIGKILL')
      for (const pid of owned) {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {}
      }
      await exited
      await rm(evidence, { recursive: true, force: true })
    }
  },
  20000,
)

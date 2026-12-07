import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { listNativeProcesses, listPtySession } from './production-native-processes.mjs'

const skip = process.platform !== 'linux' && 'requires Linux procfs'

test(
  'process proof binds the native executable to its exact script and identity',
  { skip, timeout: 5000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-native-identity-'))
    let child
    try {
      const executable = await realpath(process.execPath)
      const script = join(await realpath(root), 'producer.mjs')
      await writeFile(script, "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)\n")
      const conversation = '046ccca7-e0ce-4a2a-a2c2-1442822fac47'
      child = spawn(executable, [script, '--session-id', conversation], {
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: root,
      })
      const exited = once(child, 'exit')
      try {
        await Promise.race([
          once(child.stdout, 'data'),
          exited.then(() => {
            throw new Error('native identity producer exited before readiness')
          }),
        ])
        const lookup = async () =>
          (await listNativeProcesses({ executable, script }, { binding: true })).find(
            ({ pid }) => pid === child.pid,
          )
        const first = await lookup()
        assert(first)
        assert.equal(first.executable, executable)
        assert.equal(first.ppid, process.pid)
        assert.equal(first.cwd, await realpath(root))
        assert.equal(first.conversation, conversation)
        assert.match(first.startTicks, /^[1-9]\d*$/)
        assert.deepEqual(await lookup(), first)
        assert(
          (await listPtySession(first.sid)).some(
            ({ pid, startTicks }) => pid === first.pid && startTicks === first.startTicks,
          ),
        )
        assert.deepEqual(
          await listNativeProcesses({ executable, script: `${script}.wrong` }, { binding: true }),
          [],
        )
        assert.deepEqual(await listNativeProcesses({ executable: script }, { binding: true }), [])
      } finally {
        child.kill('SIGTERM')
        await exited
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

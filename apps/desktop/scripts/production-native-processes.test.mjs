import assert from 'node:assert/strict'
import { readlink, realpath } from 'node:fs/promises'
import test from 'node:test'
import { listNativeProcesses, listPtySession } from './production-native-processes.mjs'

const skip = process.platform !== 'linux' && 'requires Linux procfs'

test(
  'process proof binds the native executable to its exact script and identity',
  { skip, timeout: 5000 },
  async () => {
    const executable = await readlink('/proc/self/exe')
    const script = await realpath(process.argv[1])
    const options = { executable, script }
    const lookup = async () =>
      (await listNativeProcesses(options, { binding: true })).find(({ pid }) => pid === process.pid)
    const first = await lookup()
    assert(first)
    assert.equal(first.executable, await realpath(process.execPath))
    assert.equal(first.ppid, process.ppid)
    assert.equal(first.cwd, process.cwd())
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
  },
)

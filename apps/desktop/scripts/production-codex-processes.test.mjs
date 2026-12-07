import assert from 'node:assert/strict'
import { readlink, realpath } from 'node:fs/promises'
import test from 'node:test'
import { listNativeCodex, listPtySession } from './production-codex-processes.mjs'

const skip = process.platform !== 'linux' && 'requires Linux procfs'

test(
  'process proof names the executable and the exact running process identity',
  { skip, timeout: 5000 },
  async () => {
    const executable = await readlink('/proc/self/exe')
    const lookup = async () =>
      (await listNativeCodex(executable)).find(({ pid }) => pid === process.pid)
    const first = await lookup()
    assert(first)
    assert.equal(first.executable, await realpath(process.execPath))
    assert.equal(first.ppid, process.ppid)
    assert.match(first.startTicks, /^[1-9]\d*$/)
    assert.deepEqual(await lookup(), first)
    assert(
      (await listPtySession(first.sid)).some(
        ({ pid, startTicks }) => pid === first.pid && startTicks === first.startTicks,
      ),
    )
    assert.deepEqual(
      await listNativeCodex(process.argv[1]),
      [],
      'a path in argv is not executable provenance',
    )
  },
)
